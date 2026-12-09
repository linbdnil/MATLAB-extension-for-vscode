'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { RunSectionsController } = require('../../services/sections/execution/RunSections');

function createHarness (sectionResult, release = 'R2026b') {
  const calls = { evaluated: [], info: [], errors: [], revealed: [] };
  const selection = { active: { line: 3, character: 4 }, isEqual: other => other === selection };
  const text = '%% A\na=1;\n%% B\nb=2;\n%% C\nc=3;';
  const editor = {
    document: { languageId: 'matlab', fileName: '/project/example.m', lineCount: 6, getText: () => text },
    selection,
    revealRange: range => calls.revealed.push(range)
  };
  const vscode = {
    Range: class {
      constructor (startLine, startCharacter, endLine, endCharacter) {
        this.start = { line: startLine, character: startCharacter };
        this.end = { line: endLine, character: endCharacter };
      }
    },
    window: {
      activeTextEditor: editor,
      showTextDocument: async (document, options) => {
        assert.equal(document, editor.document);
        editor.selection = { active: options.selection.end };
        return editor;
      },
      showInformationMessage: message => calls.info.push(message),
      showErrorMessage: message => calls.errors.push(message)
    }
  };
  const adapter = {
    getReadyMvm: async () => ({
      getMatlabRelease: () => release,
      isDebugging: () => false,
      feval: async (...args) => calls.evaluated.push(args)
    }),
    callMatlab: async action => action()
  };
  const controller = new RunSectionsController(vscode, {
    getSectionForEditor: () => sectionResult
  }, adapter, undefined, {
    async openTerminalOrBringToFront () {}
  });
  return { adapter, calls, controller, editor, selection, text };
}

const sectionRanges = [0, 2, 4].map(line => ({
  range: { start: { line }, end: { line: line + 1 } }
}));
const ready = { status: 'ready', section: sectionRanges[1], sectionRanges };

test('runs above or below with the complete editor buffer and official section ranges', async () => {
  const harness = createHarness(ready);
  await harness.controller.execute('above');
  await harness.controller.execute();
  assert.deepEqual(harness.calls.evaluated, [[1, 2], [3, 6]].map(([start, end]) => [
    'matlab.internal.editor.evaluateCode', 0,
    ['example.m', 'example.m', harness.text, start, end, -1, 'vscode', '', false, false, [[1, 2], [3, 4], [5, 6]]],
    true, ['Debugging']
  ]));
  assert.equal(harness.editor.selection, harness.selection);
});

test('uses the legacy MathWorks character-range protocol on R2023a', async () => {
  const harness = createHarness(ready, 'R2023a');
  await harness.controller.execute();
  assert.deepEqual(harness.calls.evaluated[0][2], [
    'example.m', 'example.m', harness.text, 10, 20, -1, 'vscode', '', false, false
  ]);
});

test('skips unsupported section data and an empty range above the first section', async () => {
  for (const result of [{ status: 'notReady' }, { status: 'unavailable' }, { ...ready, section: sectionRanges[0] }]) {
    const harness = createHarness(result);
    await harness.controller.execute('above');
    assert.equal(harness.calls.evaluated.length, 0);
    assert.equal(harness.calls.info.length, result.status === 'unavailable' ? 0 : 1);
  }
});

test('executes only the current section and waits for completion before advancing', async () => {
  const harness = createHarness(ready);
  let finish;
  const completed = new Promise(resolve => { finish = resolve; });
  let started;
  const evaluating = new Promise(resolve => { started = resolve; });
  harness.adapter.callMatlab = async action => {
    await action();
    started();
    return completed;
  };
  const running = harness.controller.execute('advance');
  await evaluating;
  assert.deepEqual(harness.calls.evaluated[0][2].slice(3, 5), [3, 4]);
  assert.equal(harness.editor.selection, harness.selection);
  finish();
  await running;
  assert.deepEqual(harness.editor.selection.active, { line: 4, character: 0 });
  assert.equal(harness.calls.revealed.length, 1);
});

test('runs the final section without moving the cursor', async () => {
  const harness = createHarness({ ...ready, section: sectionRanges[2] });
  await harness.controller.execute('advance');
  assert.deepEqual(harness.calls.evaluated[0][2].slice(3, 5), [5, 6]);
  assert.equal(harness.editor.selection, harness.selection);
  assert.deepEqual(harness.calls.revealed, []);
});

test('leaves the cursor in place after a reported MATLAB failure or a document change', async () => {
  const failure = createHarness(ready);
  failure.adapter.callMatlab = async () => { throw new Error('Evaluation failed'); };
  await failure.controller.execute('advance');
  assert.deepEqual(failure.calls.errors, ['Evaluation failed']);
  assert.equal(failure.editor.selection, failure.selection);

  const edited = createHarness(ready);
  edited.adapter.callMatlab = async action => {
    await action();
    edited.editor.document.version = 2;
  };
  await edited.controller.execute('advance');
  assert.equal(edited.editor.selection, edited.selection);
});

test('routes current, above, below and advance through section debugging when enabled', async () => {
  const h = createHarness(ready);
  let mode = 'blankCopy';
  h.controller.vscode.workspace = { getConfiguration: () => ({ get: (key, fallback) => key === 'sections.executionMode' ? mode : fallback }) };
  const ranges = [];
  h.controller.debugRunner = { run: async (document, args, mvm, blankRange) => {
    assert.equal(document, h.editor.document);
    assert.equal(args[2], h.text);
    assert.equal(args[6], 'mct');
    assert.deepEqual(blankRange, mode === 'blankCopy' ? { start: args[3] - 1, end: args[4] - 1 } : undefined);
    ranges.push([args[3] - 1, args[4] - 1]);
  } };
  for (const direction of ['current', 'above', 'below', 'advance']) await h.controller.execute(direction);
  assert.deepEqual(ranges, [[2, 3], [0, 1], [2, 5], [2, 3]]);
  mode = 'evaluateCode';
  await h.controller.execute('current');
  assert.deepEqual(h.calls.evaluated, []);
});

test('selection execution preserves columns and excludes the first unselected line', async () => {
  const h = createHarness(undefined);
  const lines = h.text.split('\n');
  h.editor.document.offsetAt = ({ line, character }) =>
    lines.slice(0, line).reduce((offset, text) => offset + text.length + 1, character);
  h.editor.document.lineAt = line => ({ text: lines[line] });
  for (const [end, expected, last] of [
    [{ line: 3, character: 3 }, '  2 ', 4],
    [{ line: 4, character: 0 }, '  2;', 4]
  ]) {
    h.editor.selection = { start: { line: 3, character: 2 }, end, isEmpty: false };
    h.editor.selections = [h.editor.selection];
    await h.controller.executeSelection();
    const args = h.calls.evaluated.at(-1)[2];
    assert.equal(args[2].split('\n')[3], expected);
    assert.deepEqual(args.slice(3, 5), [4, last]);
    assert.equal(args[2].split('\n')[4], '%% C');
  }
});

test('selection temporary-script mode accepts only one saved script selection', () => {
  const h = createHarness(undefined);
  let mode = 'temporaryScript';
  h.controller.vscode.workspace = { getConfiguration: () => ({ get: (key, fallback) => key === 'selection.executionMode' ? mode : fallback }) };
  h.controller.vscode.debug = {};
  h.editor.document.uri = { scheme: 'file' };
  h.editor.document.fileName = 'C:/work/example.m';
  h.editor.selections = [h.editor.selection];
  h.editor.selection.isEmpty = false;
  assert.equal(h.controller.selectionUsesTemporaryScript(h.editor), true);
  h.editor.selection.isEmpty = true;
  assert.equal(h.controller.selectionUsesTemporaryScript(h.editor), false);
  assert.equal(h.controller.canUseTemporaryScript(h.editor), true);
  h.editor.selection.isEmpty = false;
  mode = 'commandWindow';
  assert.equal(h.controller.selectionUsesTemporaryScript(h.editor), false);
  mode = 'temporaryScript';
  h.controller.vscode.debug.activeDebugSession = { type: 'matlab' };
  assert.equal(h.controller.selectionUsesTemporaryScript(h.editor), false);
});

test('selection execution uses the section temporary-file range', async () => {
  const h = createHarness(undefined);
  const lines = h.text.split('\n');
  h.editor.document.offsetAt = ({ line, character }) =>
    lines.slice(0, line).reduce((offset, text) => offset + text.length + 1, character);
  h.editor.document.lineAt = line => ({ text: lines[line] });
  h.editor.selection = { start: { line: 3, character: 2 }, end: { line: 3, character: 3 }, isEmpty: false };
  h.editor.selections = [h.editor.selection];
  let mode = 'blankCopy';
  h.controller.vscode.workspace = { getConfiguration: () => ({ get: (key, fallback) => key === 'sections.executionMode' ? mode : fallback }) };
  const seen = [];
  h.controller.debugRunner = { run: async (document, args, mvm, blankRange, snapshot) => {
    seen.push({ source: args[2], editorId: args[6], blankRange, snapshot });
  } };
  await h.controller.executeSelection();
  mode = 'evaluateCode';
  await h.controller.executeSelection();
  assert.equal(seen[0].source.split('\n')[3], '  2 ');
  assert.equal(seen[0].snapshot, h.text);
  assert.equal(seen[0].editorId, 'mct');
  assert.deepEqual(seen[0].blankRange, { start: 3, end: 3 });
  assert.deepEqual(seen[1].blankRange, { start: 3, end: 3 });
  assert.deepEqual(h.calls.evaluated, []);
  h.editor.document.uri = { scheme: 'file' };
  h.controller.vscode.debug = {};
  h.controller.vscode.Selection = class {
    constructor (line, character, endLine, endCharacter) {
      this.start = { line, character };
      this.end = { line: endLine, character: endCharacter };
    }
  };
  h.editor.selection = { isEmpty: true, active: { line: 3, character: 0 } };
  h.editor.selections = [h.editor.selection];
  await h.controller.executeLine();
  assert.equal(seen.at(-1).source.split('\n')[3], 'b=2;');
  assert.deepEqual(seen.at(-1).blankRange, { start: 3, end: 3 });
});
