'use strict';

const path = require('node:path');
const { methodImplementation } = require('../symbols/MethodImplementation');
const { setTimeout: delay } = require('node:timers/promises');

const WORKSPACE_NAME = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/u;
const WORKSPACE_MATRIX_LIMIT = 10;
const WORKSPACE_MATRIX_EDGE = 3;
const DEFAULT_AXIS = { threshold: WORKSPACE_MATRIX_LIMIT, leading: WORKSPACE_MATRIX_EDGE, trailing: WORKSPACE_MATRIX_EDGE };
const MATRIX_PREVIEW_PREFIX = '__MATLAB_CONCISE_MATRIX__';

class MatlabSourceUnavailableError extends Error {}

class MatlabExecutionError extends Error {
  constructor (message, cause) {
    super(message);
    this.name = 'MatlabExecutionError';
    this.cause = cause;
  }
}

function extractMatlabErrorMessage (error) {
  if (typeof error === 'string') {
    return error;
  }
  if (error !== null && typeof error === 'object') {
    if (typeof error.message === 'string') {
      return error.message;
    }
    if (typeof error.msg === 'string') {
      return error.msg;
    }
  }
  return String(error);
}

function matlabStringLiteral (value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function sameMatlabFile (located, file) {
  if (typeof located !== 'string' || !path.isAbsolute(located)) return false;
  const normalize = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  return normalize(located) === normalize(file);
}

function helpwinTopic (name) {
  return encodeURIComponent(name).replaceAll('%3A', ':').replaceAll('%3E', '>');
}

function workspaceNameCheck (name) {
  const [root, ...fields] = name.split('.');
  const checks = [`builtin('exist',${matlabStringLiteral(root)},'var') == 1`];
  let parent = root;
  for (const field of fields) {
    // Traverse scalar structs without evaluating object properties or methods.
    checks.push(`builtin('isstruct',${parent})`, `builtin('isscalar',${parent})`,
      `builtin('isfield',${parent},${matlabStringLiteral(field)})`);
    parent += '.' + field;
  }
  return checks.join(' && ');
}

class MatlabSession {
  // Owns MATLAB/MathWorks protocol details. SymbolResolver owns the policy for
  // choosing a target; UI modules should not assemble new lookup expressions.
  constructor (vscodeApi, { client, mvm }) {
    this.vscode = vscodeApi;
    this.client = client;
    this.mvm = mvm;
    this.parsedDocuments = new WeakMap();
  }

  // Semantic queries: parse the current buffer, inspect scope, resolve definitions.
  async parseDocument (request, token) {
    if (!request.document || !request.file || token?.isCancellationRequested) return undefined;
    const mvm = request.preview === false ? await this.getReadyMvm() : this.mvm;
    for (let attempt = 0; attempt < 8 && mvm.isBusy?.() && !mvm.isDebugging(); attempt++) {
      if (token?.isCancellationRequested) return undefined;
      await delay(50);
    }
    if (mvm.getMatlabState?.() !== 'connected' || (!mvm.isDebugging() && mvm.isBusy?.())) return undefined;
    const cached = this.parsedDocuments.get(request.document);
    if (request.analysisText === undefined && cached?.version === request.version) return cached.data;
    const code = request.analysisText ?? request.document.getText();
    const literal = "strjoin({" + code.split(/\r?\n/u).map(matlabStringLiteral).join(',') + "},char(10))";
    const limit = this.vscode.workspace.getConfiguration('MATLAB', request.uri).get('maxFileSizeForAnalysis', 0);
    const expression = 'jsonencode(matlabls.handlers.indexing.parseInfoFromDocument(' +
      literal + ',' + matlabStringLiteral(path.normalize(request.file)) + ',' +
      (Number.isFinite(limit) && limit >= 0 ? limit : 0) + '))';
    const response = await this.evaluateInWorkspace(mvm, false, expression, 1);
    const data = JSON.parse(response?.result?.[0] ?? 'null');
    if (token?.isCancellationRequested || request.document.version !== request.version) return undefined;
    if (request.analysisText === undefined && data?.globalScope && !data.errorInfo) this.parsedDocuments.set(request.document, { version: request.version, data });
    return data;
  }

  async lookupCallable (name, file, token) {
    if (!WORKSPACE_NAME.test(name) || token?.isCancellationRequested) return undefined;
    const mvm = this.mvm;
    if (mvm.getMatlabState?.() !== 'connected' || (!mvm.isDebugging() && mvm.isBusy?.())) return undefined;
    const response = await this.callMatlab(() => mvm.feval(
      'matlabls.handlers.navigation.resolveNameToPath', 1, [name, file], false));
    const location = response?.result?.[0];
    if (typeof location === 'string' && path.isAbsolute(location)) {
      const classResponse = await this.evaluateInWorkspace(mvm, false,
        "builtin('exist'," + matlabStringLiteral(name) + ",'class')", 1);
      return { kind: classResponse?.result?.[0] === 8 ? 'class' : 'function', topic: name, file: location,
        helpFile: /\.m$/iu.test(location) ? location : undefined };
    }
    return this.lookupGlobal(name, token);
  }

  async definitions (request, token) {
    if (!request.uri || token?.isCancellationRequested || request.completion) return [];
    const mvm = this.mvm;
    if (mvm.getMatlabState?.() !== 'connected') return [];
    const params = { textDocument: { uri: request.uri.toString() }, position: request.position };
    // String-method JSON-RPC treats an explicit undefined as a second positional
    // parameter, not an absent cancellation token. LSP requires named parameters.
    const result = token === undefined
      ? await this.client.sendRequest('textDocument/definition', params)
      : await this.client.sendRequest('textDocument/definition', params, token);
    return (Array.isArray(result) ? result : result ? [result] : []).map(item => ({
      file: this.vscode.Uri.parse(item.targetUri ?? item.uri).fsPath,
      range: item.targetSelectionRange ?? item.range
    }));
  }

  async inspectWorkspace (name, { preview = true, allowBase = false, file, functionName } = {}, token) {
    if (!WORKSPACE_NAME.test(name) || token?.isCancellationRequested) return undefined;
    const mvm = preview ? this.mvm : await this.getReadyMvm();
    const debugging = mvm.isDebugging();
    if (preview && (mvm.getMatlabState?.() !== 'connected' || (!debugging && mvm.isBusy?.()))) return undefined;
    const query = async expression => (await this.evaluateInWorkspace(mvm, debugging, expression, 1))?.result?.[0];
    if (debugging) {
      // Validate the actual eval workspace, not just the editor's active file.
      let frameFile = await query("mfilename('fullpath')");
      const frameName = await query('mfilename');
      const normalize = value => path.resolve(value.replace(/\.m$/iu, '')).toLowerCase();
      if (typeof frameFile === 'string' && this.sectionDebugSource?.temp && !this.sectionDebugSource.sourceChanged &&
          normalize(frameFile) === normalize(this.sectionDebugSource.temp)) frameFile = this.sectionDebugSource.original;
      if (!file || typeof frameFile !== 'string' || !frameFile || normalize(frameFile) !== normalize(file) ||
          (functionName && frameName !== functionName && !String(frameName).endsWith('>' + functionName))) return undefined;
    } else if (!allowBase) return undefined;
    const workspace = debugging ? 'debug' : 'base';
    if (await query("builtin('double'," + workspaceNameCheck(name) + ')') === 1) return { kind: 'variable', workspace, ...(debugging ? { frameFile: file, functionName } : {}) };
    const rootExists = await query("builtin('exist'," + matlabStringLiteral(name.split('.')[0]) + ",'var')") === 1;
    if (!rootExists || !name.includes('.')) return { rootExists, workspace };
    const qualified = await this.qualifyInstanceMethod(name, query);
    return qualified === name ? { rootExists, workspace } :
      { rootExists, workspace, className: qualified.slice(0, qualified.lastIndexOf('.')) };
  }

  async lookupGlobal (name, token) {
    if (!WORKSPACE_NAME.test(name) || token?.isCancellationRequested) return undefined;
    const mvm = this.mvm;
    if (mvm.getMatlabState?.() !== 'connected' || mvm.isDebugging() || mvm.isBusy?.()) return undefined;
    const response = await this.evaluateInWorkspace(mvm, false,
      "jsonencode({builtin('exist'," + matlabStringLiteral(name) + ",'class'),builtin('which'," + matlabStringLiteral(name) + ')})', 1);
    const [classCode, location] = JSON.parse(response?.result?.[0] ?? '[]');
    if (typeof location !== 'string' || !location) return undefined;
    if (classCode !== 8 && !/^built-in\s*\(/iu.test(location) && !/\.(m|mlx|p|mex\w*)$/iu.test(location)) return undefined;
    return { kind: classCode === 8 ? 'class' : 'function', topic: name,
      file: path.isAbsolute(location) ? location : undefined };
  }

  // Hover-only. Built-in classes such as table report "is a built-in method" and have no .m file.
  async lookupBuiltinTopic (name, token) {
    if (!/^[A-Za-z]\w*$/u.test(name) || token?.isCancellationRequested) return undefined;
    const mvm = this.mvm;
    if (mvm.getMatlabState?.() !== 'connected' || mvm.isDebugging() || mvm.isBusy?.()) return undefined;
    const response = await this.evaluateInWorkspace(mvm, false,
      "jsonencode({builtin('exist'," + matlabStringLiteral(name) + ",'class'),builtin('which'," + matlabStringLiteral(name) + ')})', 1);
    const [classCode, location] = JSON.parse(response?.result?.[0] ?? '[]');
    const text = typeof location === 'string' ? location : '';
    const builtin = /^built-in\s*\(/iu.test(text) || /\bis a built-in method\b/iu.test(text);
    if (classCode !== 8 && !builtin) return undefined;
    return { kind: classCode === 8 ? 'class' : 'function', topic: name, source: 'builtin' };
  }

  async lookupMethod (className, methodName, expectedFile, token) {
    if (!WORKSPACE_NAME.test(className) || !/^[A-Za-z]\w*$/u.test(methodName) || token?.isCancellationRequested) return undefined;
    const mvm = this.mvm;
    if (mvm.getMatlabState?.() !== 'connected' || (!mvm.isDebugging() && mvm.isBusy?.())) return undefined;
    const query = async expression => (await this.evaluateInWorkspace(mvm, false, expression, 1))?.result?.[0];
    if (expectedFile) {
      const actual = await query("builtin('which'," + matlabStringLiteral(className) + ')');
      if (typeof actual !== 'string' || path.resolve(actual).toLowerCase() !== path.resolve(expectedFile).toLowerCase()) return undefined;
    }
    if (await query("builtin('exist'," + matlabStringLiteral(className) + ",'class')") !== 8) return undefined;
    const target = await this.methodSource(mvm, className + '.' + methodName).catch(() => undefined);
    return target ? { ...target, kind: 'method', method: true, receiverClass: className } :
      { kind: 'unresolved', reason: 'method-not-found-in-owner', boundClass: className };
  }

  // Documentation queries preserve the target identity chosen by the resolver.
  async getHelpText (name, { preview = false, method = false } = {}) {
    const mvm = preview ? this.mvm : await this.getReadyMvm();
    if (preview && (mvm.getMatlabState?.() !== 'connected' || (!mvm.isDebugging() && mvm.isBusy?.()))) return '';
    if (method) return this.getExactMethodHelp(mvm, name);
    return this.getFileHelp(name, mvm);
  }

  async methodSource (mvm, name) {
    if (!WORKSPACE_NAME.test(name) || !name.includes('.')) return undefined;
    const separator = name.lastIndexOf('.');
    const className = name.slice(0, separator);
    const methodName = name.slice(separator + 1);
    const debugging = mvm.isDebugging();
    const query = async expression => (await this.evaluateInWorkspace(mvm, debugging, expression, 1))?.result?.[0];
    const methods = "feval(@(c) c.MethodList,meta.class.fromName(" + matlabStringLiteral(className) + '))';
    const owners = "feval(@(m) jsonencode(unique(arrayfun(@(x) char(x.DefiningClass.Name), " +
      'm(strcmp({m.Name},' + matlabStringLiteral(methodName) + ")), 'UniformOutput', false))), " + methods + ')';
    const ownerData = await query(owners);
    if (typeof ownerData !== 'string') return undefined;
    const definingClasses = JSON.parse(ownerData);
    if (!Array.isArray(definingClasses) || definingClasses.length !== 1 || !WORKSPACE_NAME.test(definingClasses[0])) return undefined;
    const owner = definingClasses[0];
    const topic = owner + '.' + methodName;
    // Return slash-separated paths across the MATLAB/extension-host transport.
    const queryPath = expression => query("strrep(" + expression + ",filesep,'/')");
    const ownerFile = await queryPath("builtin('which'," + matlabStringLiteral(owner) + ')');
    return methodImplementation(this.vscode, owner, ownerFile, methodName, () =>
      queryPath('feval(@(r) char(r.nameLocation),matlab.lang.internal.introspective.resolveName(' +
        matlabStringLiteral(topic) + '))'));
  }

  async getExactMethodHelp (mvm, name) {
    const target = await this.methodSource(mvm, name);
    return target ? this.getFileHelp(target.helpFile ?? target.topic, mvm) : '';
  }

  async getFileHelp (file, session) {
    const mvm = session ?? this.mvm;
    // VS Code lowercases Windows drive letters, but MATLAB help can match them case-sensitively.
    const helpTarget = file.replace(/^[a-z](?=:[\\/])/u, drive => drive.toUpperCase());
    let response = await this.evaluateInWorkspace(mvm, false,
      'help(' + matlabStringLiteral(helpTarget) + ')', 1);
    // HELP cannot discover local functions in some files outside the MATLAB path.
    // Keep the exact resolved file/member in that case; never retry a bare name.
    if (!response?.result?.[0]?.trim() && file.includes('>')) {
      response = await this.evaluateInWorkspace(mvm, false,
        'char(matlab.internal.help.getMFileHelpText(' + matlabStringLiteral(helpTarget) + ',@fileread,false))', 1);
    }
    return typeof response?.result?.[0] === 'string' ? response.result[0].trim() : '';
  }

  async openLiveScript (file) {
    const mvm = await this.getReadyMvm();
    await this.callMatlab(() => mvm.eval('open(' + matlabStringLiteral(file) + ');'));
  }

  async openHelp (name) {
    const mvm = await this.getReadyMvm();
    await this.evaluateInWorkspace(mvm, mvm.isDebugging(), 'doc(' + matlabStringLiteral(name) + ')', 0);
  }

  async getDocumentationUrl (name) {
    const mvm = await this.getReadyMvm();
    const debugging = mvm.isDebugging();
    const query = async expression => (await this.evaluateInWorkspace(mvm, debugging, expression, 1))?.result?.[0];
    const file = String(name).split('>')[0];
    // A resolved file that which cannot see, such as private/record.m, must not
    // be replaced by the product page for the same function name.
    if (path.isAbsolute(file) && /\.m$/iu.test(file)) {
      const located = await query("builtin('which'," + matlabStringLiteral(path.basename(file, '.m')) + ')');
      if (!sameMatlabFile(located, file)) {
        let base = await query('char(connector.getBaseUrl)');
        if (typeof base !== 'string' || !/^https?:\/\//iu.test(base)) {
          throw new Error('MATLAB did not return a documentation URL for "' + name + '".');
        }
        if (!base.endsWith('/')) base += '/';
        return base + 'ui/help/helpwin/index.html?topic=' + helpwinTopic(name) + '&helpCommandOption=doc';
      }
    }
    // Use the same resolver and active documentation location as MATLAB doc.
    // The topic has already been resolved; workspace variables must not shadow it.
    const topic = 'matlab.internal.doc.reference.ReferenceTopicInput({' + matlabStringLiteral(name) +
      "},struct('name',{},'class',{}))";
    const expression = 'char(getNavigationUrl(toActiveDocLocation(' +
      'matlab.internal.doc.reference.getReferencePage(' + topic + '))))';
    const response = await this.evaluateInWorkspace(mvm, mvm.isDebugging(), expression, 1);
    const url = response?.result?.[0];
    if (typeof url !== 'string' || !/^https?:\/\//iu.test(url)) {
      throw new Error('MATLAB did not return a documentation URL for "' + name + '".');
    }
    return url;
  }

  // Workspace values: explicit variable opening and read-only hover previews.
  async inspectMatFile (file) {
    const mvm = await this.getReadyMvm();
    const response = await this.evaluateInWorkspace(mvm, false,
      `jsonencode(whos('-file',${matlabStringLiteral(file)}))`, 1);
    const data = JSON.parse(response.result[0]);
    return Array.isArray(data) ? data : [data];
  }

  async getBaseVariableNames () {
    const mvm = await this.getReadyMvm();
    const response = await this.evaluateInWorkspace(mvm, false, 'jsonencode(who)', 1);
    const data = JSON.parse(response.result[0]);
    return Array.isArray(data) ? data : [data];
  }

  async loadMatVariables (file, mappings, overwrite = false) {
    if (!mappings.length) return;
    const mvm = await this.getReadyMvm();
    const sources = mappings.map(item => matlabStringLiteral(item.source));
    const targets = mappings.map(item => matlabStringLiteral(item.target));
    // Load once into an anonymous function's local argument. No temporary base variables.
    const transfer = `feval(@(data)cellfun(@(source,target)assignin('base',target,data.(source)),` +
      `{${sources.join(',')}},{${targets.join(',')}},'UniformOutput',false),` +
      `load(${matlabStringLiteral(file)},${sources.join(',')}));`;
    const guard = overwrite ? '' :
      `assert(isempty(intersect(who,{${targets.join(',')}})),` +
      `'Workspace variables changed; retry loading the MAT-file.');`;
    await this.evaluateInWorkspace(mvm, false, guard + transfer, 0);
  }

  async openVariable (variableName, { baseWorkspace = false, frameFile, functionName } = {}) {
    const mvm = await this.getReadyMvm();
    if (frameFile) {
      const current = await this.inspectWorkspace(variableName, { preview: false, file: frameFile, functionName });
      if (current?.kind !== 'variable' || current.workspace !== 'debug') {
        throw new MatlabSourceUnavailableError('The paused MATLAB workspace has changed. Resolve the variable again.');
      }
    }
    const command = 'openvar(' + matlabStringLiteral(variableName) + ')';
    await this.evaluateInWorkspace(mvm, !baseWorkspace && mvm.isDebugging(), command, 0);
  }

  async getWorkspaceDataTip (name, token, { compact = false, rows = DEFAULT_AXIS, columns = DEFAULT_AXIS } = {}) {
    if (token?.isCancellationRequested || !WORKSPACE_NAME.test(name)) return undefined;

    const mvm = this.mvm;
    if (token?.isCancellationRequested || mvm.getMatlabState?.() !== 'connected' ||
        mvm.isDebugging() || mvm.isBusy?.()) return undefined;

    // Create handles in their own scope so base variables such as size and string cannot shadow these calls.
    const isMatrix = '@(x) ~isobject(x) && (isnumeric(x) || islogical(x)) && ismatrix(x) && ~isempty(x)' +
      (compact ? ' && ~isscalar(x)' : ' && (size(x,1) > ' + rows.threshold + ' || size(x,2) > ' + columns.threshold + ')');
    const indices = ({ threshold, leading, trailing }) => str2funcExpression(
      '@(n) [1:min(n,' + leading + '),(' + (leading + 1) + '+(n>' + threshold + ')*(n-' + (leading + trailing) + ')):n]');
    const str2funcExpression = code => 'str2func(' + matlabStringLiteral(code) + ')';
    const serialize = '@(x,r,c) jsonencode(struct(\'size\',size(x),\'class\',class(x),\'values\',' +
      'reshape(fillmissing(string(full(x(r(size(x,1)),c(size(x,2))))),\'constant\',"NaN"),1,[])))';
    const checkMatrix = 'feval(' + str2funcExpression(isMatrix) + ',' + name + ')';
    const sample = 'feval(' + [str2funcExpression(serialize), name, indices(rows), indices(columns)].join(',') + ')';
    const cornerPreview = `fprintf('${MATRIX_PREVIEW_PREFIX}%s',${sample});`;
    const body = `if ${workspaceNameCheck(name)}, if ${checkMatrix}, ${cornerPreview} ` +
      `else, datatipinfo(${matlabStringLiteral(name)}); end; end`;
    const expression = 'evalc(' + matlabStringLiteral(body) + ')';
    const response = await this.evaluateInWorkspace(mvm, false, expression, 1);
    if (token?.isCancellationRequested || mvm.isDebugging() || mvm.isBusy?.()) return undefined;
    const preview = response?.result?.[0];
    if (typeof preview !== 'string') return undefined;
    const value = preview.trim();
    if (value.startsWith(MATRIX_PREVIEW_PREFIX)) {
      return JSON.parse(value.slice(MATRIX_PREVIEW_PREFIX.length));
    }
    return value;
  }

  // Locate source for an already-resolved callable, including built-in wrappers.
  async resolveSource (name) {
    const mvm = await this.getReadyMvm();
    // Use the same workspace for all lookups in this request.
    const debugging = mvm.isDebugging();
    const query = async (expression, action) => {
      try {
        const response = await this.evaluateInWorkspace(mvm, debugging, expression, 1);
        if (!Array.isArray(response?.result) || response.result.length === 0) {
          throw new MatlabExecutionError('No result was returned.');
        }
        return response.result[0];
      } catch (error) {
        throw new MatlabExecutionError(action + ': ' + error.message, error);
      }
    };

    const literal = matlabStringLiteral(name);
    const isIdentifier = /^[A-Za-z][A-Za-z0-9_]*$/u.test(name);
    const qualifiedName = name;
    const expression = 'matlab.lang.internal.introspective.resolveFile(' +
      matlabStringLiteral(qualifiedName) + ',matlab.lang.internal.introspective.IntrospectiveContext.caller)';
    let result;
    try {
      const response = await this.evaluateInWorkspace(mvm, debugging, expression, 3);
      result = response?.result;
    } catch (error) {
      throw new MatlabExecutionError('Resolving MATLAB source for ' + qualifiedName + ': ' + error.message, error);
    }
    const [found, file, selectionKey] = result ?? [];
    if ((found !== true && found !== 1) || typeof file !== 'string' || !/\.(m|mlx)$/iu.test(file)) {
      let compiledFile = file;
      if (isIdentifier) {
        const location = await query("builtin('which'," + literal + ')', 'Locating MATLAB function ' + name);
        compiledFile = location || file;
        if (typeof location === 'string' && /^built-in\s*\(/iu.test(location)) {
          const builtinPath = /^built-in\s*\((.*)\)$/iu.exec(location)?.[1];
          if (builtinPath && path.isAbsolute(builtinPath)) {
            const file = /\.m$/iu.test(builtinPath) ? builtinPath : builtinPath + '.m';
            const check = await this.callMatlab(() => mvm.feval('isfile', 1, [file], false));
            if (check?.result?.[0] === true || check?.result?.[0] === 1) return { file, selectionKey: '' };
          }
          const sourceName = matlabStringLiteral(name + '.m');
          const source = await query("builtin('which'," + sourceName + ')', 'Locating MATLAB source for ' + name);
          if (typeof source === 'string' && path.isAbsolute(source) && /\.m$/iu.test(source)) {
            return { file: source, selectionKey: '' };
          }
          return { builtin: name };
        }
      }
      const prefix = 'Unable to open "' + qualifiedName + '". ';
      if (typeof compiledFile === 'string' && /\.p$/iu.test(compiledFile)) {
        throw new MatlabSourceUnavailableError(prefix + 'MATLAB resolved it to a protected P-code file without openable source.');
      }
      if (typeof compiledFile === 'string' && /\.mex\w*$/iu.test(compiledFile)) {
        throw new MatlabSourceUnavailableError(prefix + 'MATLAB resolved it to a compiled MEX file without openable source.');
      }
      throw new MatlabSourceUnavailableError(prefix + 'MATLAB could not find an openable source file for this name.');
    }
    const check = await this.callMatlab(() => mvm.feval('isfile', 1, [file], false));
    if (check?.result?.[0] !== true && check?.result?.[0] !== 1) {
      throw new MatlabSourceUnavailableError('Unable to open "' + qualifiedName + '". The resolved source file no longer exists: ' + file);
    }
    return { file, selectionKey };
  }

  async qualifyInstanceMethod (name, query) {
    const instanceMethod = /^([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*)\.([A-Za-z][A-Za-z0-9_]*)$/u.exec(name);
    if (!instanceMethod) return name;

    const [, instance, method] = instanceMethod;
    const exists = instance.includes('.') ? workspaceNameCheck(instance) :
      "exist(" + matlabStringLiteral(instance) + ",'var') == 1";
    const lookup = 'double(' + exists + ' && ' +
      'isobject(' + instance + ') && ismethod(' + instance + ',' + matlabStringLiteral(method) + '))';
    const hasMethod = await query(lookup, 'Checking MATLAB method ' + name);
    if (hasMethod !== 1) return name;

    const className = await query("builtin('class'," + instance + ')', 'Reading MATLAB class of ' + instance);
    if (typeof className !== 'string' || className.length === 0) {
      throw new MatlabExecutionError('MATLAB did not return the class of ' + instance + '.');
    }
    return className + '.' + method;
  }

  // Execution transport and error normalization; no retries/recovery of user code.
  async getReadyMvm () {
    const mvm = this.mvm;
    try {
      await mvm.getReadyPromise();
    } catch (error) {
      throw new MatlabExecutionError('MATLAB is not ready.', error);
    }
    return mvm;
  }

  async evaluateInWorkspace (mvm, debugging, expression, nargout) {
    return this.callMatlab(() => debugging
      ? mvm.feval('eval', nargout, [expression], false)
      : mvm.feval('evalin', nargout, ['base', expression], false));
  }

  async callMatlab (evaluate) {
    let response;
    try {
      response = await evaluate();
    } catch (error) {
      throw new MatlabExecutionError(error?.message ?? 'MATLAB could not complete the request.', error);
    }
    if (response?.error != null) {
      throw new MatlabExecutionError(extractMatlabErrorMessage(response.error), response.error);
    }
    return response;
  }
}

module.exports = {
  WORKSPACE_MATRIX_LIMIT,
  WORKSPACE_MATRIX_EDGE,
  MatlabSession,
  MatlabExecutionError,
  MatlabSourceUnavailableError,
  extractMatlabErrorMessage,
  matlabStringLiteral
};
