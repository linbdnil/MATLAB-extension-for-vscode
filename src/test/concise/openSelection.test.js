'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { getOpenTarget } = require('../../services/symbols/EditorTarget');
const { openEditorSelection: openWithResolver } = require('../../services/symbols/OpenSelection');
async function openEditorSelection (vscode, adapter) {
  return openWithResolver(vscode, adapter, {
    capture: (document, position, name) => ({ document, position, name }),
    stale: () => false,
    resolve: async request => ({ kind: 'function', topic: request.name })
  });
}

function editorFor (text, start, end = start) {
  const positionAt = character => ({ line: 0, character });
  const selection = { start: positionAt(start), active: positionAt(end), isEmpty: start === end };
  return {
    document: {
      languageId: 'matlab',
      getText: () => text.slice(start, end),
      lineAt: () => ({ text }),
      offsetAt: point => point.character,
      positionAt
    },
    selection,
    selections: [selection]
  };
}

test('uses the dotted name through the component under the cursor', () => {
  const line = 'x = msos804a.close();';
  assert.equal(getOpenTarget(editorFor(line, line.indexOf('close') + 2)), 'msos804a.close');
  assert.equal(getOpenTarget(editorFor(line, line.indexOf('msos') + 1)), 'msos804a');
  assert.equal(getOpenTarget(editorFor('pkg.Object.close()', 6)), 'pkg.Object');
  assert.equal(getOpenTarget(editorFor('a.*b', 3)), 'b');
  assert.equal(getOpenTarget(editorFor('a.b.c', 2)), 'a.b');
});

test('extracts names from selections without passing arguments to MATLAB', () => {
  const line = '  msos804a.close(1)';
  assert.equal(getOpenTarget(editorFor(line, 0, line.length)), 'msos804a.close');
  assert.equal(getOpenTarget(editorFor(line, line.indexOf('close'), line.indexOf('close') + 5)),
    'msos804a.close');
  assert.equal(getOpenTarget(editorFor('foo(x)', 0, 6)), 'foo');
  assert.equal(getOpenTarget(editorFor('foo; bar()', 0, 10)), undefined);
});

test('passes the qualified name to the MATLAB adapter', async () => {
  const opened = [];
  const vscode = {
    window: {
      activeTextEditor: editorFor('msos804a.close()', 11),
      showErrorMessage: assert.fail
    }
  };
  await openEditorSelection(vscode, { async resolveSource (name) { opened.push(name); } });
  assert.deepEqual(opened, ['msos804a.close']);
});

test('opens the resolved method in VS Code at the MathWorks document symbol', async () => {
  const file = 'D:/project/+dev/+scope/DSOS804A.m';
  const uri = { fsPath: file };
  const document = { uri };
  const range = { start: { line: 59, character: 8 }, end: { line: 59, character: 40 } };
  const source = 'dev.scope.DSOS804A.configureDataFormat();';
  const calls = [];
  const vscode = {
    Uri: { file: value => { assert.equal(value, file); return uri; } },
    workspace: { async openTextDocument (value) { assert.equal(value, uri); return document; } },
    commands: {
      async executeCommand (command, value) {
        assert.equal(command, 'vscode.executeDocumentSymbolProvider');
        assert.equal(value, uri);
        return [{ name: 'configureDataFormat', location: { uri, range } }];
      }
    },
    window: {
      activeTextEditor: editorFor(source, source.indexOf('configureDataFormat') + 1),
      showErrorMessage: assert.fail,
      showWarningMessage: assert.fail,
      async showTextDocument (...args) { calls.push(args); }
    }
  };

  await openEditorSelection(vscode, {
    async resolveSource (name) {
      assert.equal(name, 'dev.scope.DSOS804A.configureDataFormat');
      return { file, selectionKey: 'configureDataFormat' };
    }
  });

  assert.deepEqual(calls, [[document, { selection: range }]]);
});

test('returns an already open class file to the first line when MATLAB supplies no selection', async () => {
  const file = 'D:/project/+dev/+scope/DSOS804A.m';
  const uri = { fsPath: file };
  const document = { uri };
  const source = 'dev.scope.DSOS804A';
  const oldPosition = { line: 59, character: 8 };
  const openEditor = { document, selection: oldPosition };
  const vscode = {
    Uri: { file: () => uri },
    Range: class Range {
      constructor (...coordinates) { this.coordinates = coordinates; }
    },
    workspace: { async openTextDocument () { return document; } },
    commands: { executeCommand: assert.fail },
    window: {
      activeTextEditor: editorFor(source, source.length),
      showErrorMessage: assert.fail,
      showWarningMessage: assert.fail,
      async showTextDocument (opened, options) {
        assert.equal(opened, openEditor.document);
        openEditor.selection = options.selection ?? openEditor.selection;
        return openEditor;
      }
    }
  };

  await openEditorSelection(vscode, {
    async resolveSource (name) {
      assert.equal(name, source);
      return { file, selectionKey: '' };
    }
  });

  assert.deepEqual(openEditor.selection.coordinates, [0, 0, 0, 0]);
});

test('reports unavailable source as information and unexpected failures as errors', async () => {
  const { MatlabSourceUnavailableError } = require('../../services/matlab/MatlabSession');
  const messages = [];
  const vscode = { window: {
    activeTextEditor: { document: { languageId: 'matlab', lineAt: () => ({ text: 'rand' }) },
      selections: [0], selection: { isEmpty: true, active: { line: 0, character: 2 } } },
    showInformationMessage: message => messages.push(['info', message]),
    showErrorMessage: message => messages.push(['error', message])
  } };
  for (const error of [new MatlabSourceUnavailableError('Source unavailable'), new Error('Connection lost')]) {
    await openEditorSelection(vscode, { async resolveSource () { throw error; } });
  }
  assert.deepEqual(messages, [['info', 'Source unavailable'], ['error', 'Connection lost']]);
});

test('navigation diagnostics distinguish empty results from command exceptions without a fallback', async t => {
  const records = [];
  t.mock.method(console, 'warn', message => records.push(JSON.parse(message.slice(message.indexOf('{')))));
  const file = 'D:/project/+dev/+awg/KeysightM8195A.m';
  const document = { uri: { toString: () => 'file:///d:/project/class.m' }, languageId: 'matlab', version: 1 };
  const warnings = [];
  for (const fail of [false, true]) {
    const vscode = {
      env: { appName: 'Cursor' }, Uri: { file: () => ({ toString: () => 'file:///D:/project/class.m' }) },
      workspace: { openTextDocument: async () => document },
      commands: { executeCommand: async () => { if (fail) throw new Error('provider failed'); return []; } },
      window: { activeTextEditor: editorFor('awg.connect(false)', 6), showErrorMessage: assert.fail,
        showWarningMessage: message => warnings.push(message),
        showTextDocument: async (_document, options) => assert.equal(options.selection, undefined) }
    };
    await openEditorSelection(vscode, { resolveSource: async () => ({ file, selectionKey: 'connect' }) });
  }
  assert.equal(warnings.length, 2);
  assert.equal(records[0].phase, 'no-matching-range');
  assert.deepEqual(records[0].symbols, []);
  assert.equal(records[1].phase, 'executeDocumentSymbolProvider');
  assert.equal(records[1].error.message, 'provider failed');
  assert.equal(records[0].app, 'Cursor');
  assert.notEqual(records[0].requestedUri, records[0].documentUri);
});
