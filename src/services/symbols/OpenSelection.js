'use strict';

const { MatlabSourceUnavailableError } = require('../matlab/MatlabSession');

const BUILTIN_SCHEME = 'matlab-builtin';

const { getOpenTarget } = require('./EditorTarget');

function findSymbolRange (symbols, name) {
  for (const symbol of symbols) {
    if (symbol.name === name || symbol.name?.endsWith('.' + name)) {
      return symbol.selectionRange ?? symbol.location?.range ?? symbol.range;
    }
    const childRange = findSymbolRange(symbol.children ?? [], name);
    if (childRange !== undefined) return childRange;
  }
  return undefined;
}

async function showMatlabSource (vscode, { file, selectionKey, range }) {
  const uri = vscode.Uri.file(file);
  const document = await vscode.workspace.openTextDocument(uri);
  const diagnostic = { app: vscode.env?.appName, file, selectionKey,
    requestedUri: uri.toString(), documentUri: document.uri?.toString(),
    languageId: document.languageId, version: document.version };
  let selection = range && new vscode.Range(range.start.line, range.start.character, range.end.line, range.end.character);
  if (selection) {
    // Keep the exact range returned by the official definition provider.
  } else if (typeof selectionKey === 'string' && selectionKey.length > 0) {
    try {
      diagnostic.phase = 'executeDocumentSymbolProvider';
      const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri);
      diagnostic.phase = 'findSymbolRange';
      diagnostic.resultType = symbols === undefined ? 'undefined' : symbols === null ? 'null' :
        Array.isArray(symbols) ? 'array' : typeof symbols;
      // Record names and ranges only; never include source text or workspace values.
      const describe = items => Array.isArray(items) ? items.map(symbol => ({
        name: symbol.name, kind: symbol.kind, selectionRange: symbol.selectionRange,
        range: symbol.range, location: symbol.location,
        children: describe(symbol.children)
      })) : undefined;
      diagnostic.symbols = describe(symbols);
      selection = findSymbolRange(symbols ?? [], selectionKey);
      diagnostic.phase = selection ? 'matched' : 'no-matching-range';
    } catch (error) {
      diagnostic.error = { name: error?.name, message: error?.message, stack: error?.stack };
      // The resolved source can still be opened if its document symbols are unavailable.
    }
  } else if (Array.isArray(selectionKey) && selectionKey.length === 2 &&
      selectionKey.every(Number.isSafeInteger) && selectionKey[0] >= 1 && selectionKey[1] >= 0) {
    const [start, length] = selectionKey;
    // MATLAB offsets are one-based and include line endings.
    selection = new vscode.Range(document.positionAt(start - 1), document.positionAt(start - 1 + length));
  } else {
    selection = new vscode.Range(0, 0, 0, 0);
  }

  await vscode.window.showTextDocument(document, { selection });
  if (typeof selectionKey === 'string' && selectionKey.length > 0 && selection === undefined) {
    console.warn('[MATLAB source navigation] ' + JSON.stringify(diagnostic));
    void vscode.window.showWarningMessage('Opened MATLAB source, but VS Code could not locate ' + selectionKey + '.');
  }
}

async function openEditorSelection (vscode, adapter, resolver) {
  const editor = vscode.window.activeTextEditor;
  const name = getOpenTarget(editor);
  if (name === undefined) {
    void vscode.window.showInformationMessage('Place the cursor on a MATLAB name or select a name or call.');
    return;
  }

  try {
    const request = resolver.capture(editor.document, editor.selection.active, name, { preview: false });
    const resolved = await resolver.resolve(request);
    if (resolved.kind === 'unresolved') {
      void vscode.window.showInformationMessage('Unable to resolve "' + name + '" in this context (' + resolved.reason + ').');
      return;
    }
    if (resolved.sourceUnavailable) {
      void vscode.window.showInformationMessage('Unable to locate source for ' + resolved.topic +
        '. Class file: ' + (resolved.ownerFile || '(none)') +
        '. MATLAB method location: ' + (resolved.reportedLocation || '(none)') + '.');
      return;
    }
    if (resolved.kind === 'variable') {
      await adapter.openVariable(name, { baseWorkspace: resolved.workspace === 'base', frameFile: resolved.frameFile, functionName: resolved.functionName });
      return;
    }
    const target = resolved.file ? resolved : await adapter.resolveSource(resolved.topic);
    if (target?.file && /\.(p|mex\w*)$/iu.test(target.file)) {
      throw new MatlabSourceUnavailableError('Unable to open "' + name + '". MATLAB resolved it to protected or compiled code without openable source.');
    }
    if (resolver.stale(request)) return;
    if (target?.file && /\.mlx$/iu.test(target.file)) {
      await adapter.openLiveScript(target.file);
      return;
    }
    if (target?.builtin) {
      const uri = vscode.Uri.from({ scheme: BUILTIN_SCHEME, path: '/' + target.builtin + '.m' });
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, { preview: true });
      void vscode.window.showInformationMessage('Unable to open source for "' + target.builtin +
        '". MATLAB built-in classes and functions are compiled. Opened a read-only help preview.');
    } else if (target !== undefined) {
      await showMatlabSource(vscode, target);
    }
  } catch (error) {
    if (error instanceof MatlabSourceUnavailableError) {
      void vscode.window.showInformationMessage(error.message);
      return;
    }
    void vscode.window.showErrorMessage(error?.message ?? 'MATLAB could not open the selected name.');
  }
}

module.exports = { openEditorSelection };
