'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { registerWorkspaceHover } = require('../../workspacebrowser/WorkspaceHover');
const { registerDebugHoverCleanup } = require('../../debug/DebugHover');

async function hoverFor (preview, style, settings = {}, symbol = {}) {
  const document = { uri: { scheme: 'file' }, fileName: symbol.fileName,
    lineAt: () => ({ text: symbol.line ?? symbol.name ?? 'a.b' }) };
  let provider;
  const vscode = {
    SymbolKind: { Class: 4, Method: 5 },
    commands: { executeCommand: async () => symbol.symbols },
    languages: {
      registerHoverProvider (language, registration) {
        assert.equal(language, 'matlab');
        provider = registration;
      }
    },
    workspace: {
      getConfiguration (section, uri) {
        assert.equal(section, 'matlabConciseOpen');
        assert.equal(uri, document.uri);
        return { get: (key, fallback) => key === 'workspaceHover.style' ? style : settings[key] ?? fallback };
      }
    },
    MarkdownString: class {
      constructor (value) { this.value = value; }
      appendText (text) { this.title = text; }
      appendCodeblock (text) { this.text = text; }
    },
    Hover: class {
      constructor (contents) { this.contents = contents; }
    }
  };

  registerWorkspaceHover(vscode, {
    async getWorkspaceDataTip (name) {
      assert.equal(name, symbol.name ?? 'a.b');
      return preview;
    },
    lookupBuiltinTopic: symbol.lookupBuiltinTopic,
  }, symbol.readSummary, {
    capture: (doc, position, name) => ({ doc, position, name }),
    stale: () => false,
    resolve: async () => symbol.resolved ?? (preview ? { kind: 'variable', workspace: 'base' } :
      symbol.kind ? { topic: symbol.topic ?? symbol.name, kind: symbol.kind } : { kind: 'unresolved' })
  });
  const hover = await provider.provideHover(document, { line: 0, character: symbol.character ?? 2 }, { isCancellationRequested: false });
  if (symbol.name) return symbol.readSummary ? hover?.contents : hover?.contents[0];
  const [previewContents, action, help] = hover.contents;
  previewContents.help = help;
  const command = 'matlabConciseOpen.openHoverVariable';
  assert.equal(action.value,
    `[Open Variable in MATLAB](command:${command}?${encodeURIComponent(JSON.stringify(['a.b']))})`);
  assert.deepEqual(action.isTrusted, { enabledCommands: [command] });
  assert.equal(previewContents.isTrusted, undefined);
  return previewContents;
}

test('formats native workspace values in compact and roomy styles without changing matrix alignment', async () => {
  const preview = 'a.b: 10x10 double =\n\n    1    2\n    3    4';
  const compact = await hoverFor(preview, 'compact');
  const roomy = await hoverFor(preview, 'roomy');

  assert.equal(compact.title, 'MATLAB base workspace');
  assert.equal(compact.text, preview);
  assert.equal(roomy.title, 'MATLAB base workspace');
  assert.equal(roomy.text, preview);
});

test('aligns matrix corners with an omission marker on each oversized axis', async () => {
  const top = [1, 2, 3];
  const bottom = [18, 19, 20];
  const fullAxis = [1, 2, 3, 4, 5, 6, 7, 8];
  for (const [rows, columns, visibleRows, visibleColumns] of [
    [20, 8, [...top, 'gap', ...bottom], fullAxis],
    [8, 20, fullAxis, [...top, 'gap', ...bottom]],
    [20, 20, [...top, 'gap', ...bottom], [...top, 'gap', ...bottom]],
    [1, 20, [1], [...top, 'gap', ...bottom]],
    [20, 1, [...top, 'gap', ...bottom], [1]]
  ]) {
    const values = visibleColumns.filter(column => column !== 'gap').flatMap(column =>
      visibleRows.filter(row => row !== 'gap').map(row => `${row}:${column}`));
    const preview = { size: [rows, columns], class: 'double', values };
    const compact = await hoverFor(preview, 'compact');
    const roomy = await hoverFor(preview, 'roomy');
    const [header, blank, ...lines] = compact.text.split('\n');
    assert.equal(header, `a.b: ${rows}×${columns} double =`);
    assert.equal(blank, '');
    assert.equal(roomy.text.split('\n')[0], header);
    if (visibleColumns.length > 1) assert.ok(roomy.text.length > compact.text.length);
    assert.deepEqual(lines.map(line => line.trim().split(/ +/u)), visibleRows.map(row =>
      visibleColumns.map(column => {
        if (row === 'gap') return column === 'gap' ? '⋱' : '⋮';
        return column === 'gap' ? '…' : `${row}:${column}`;
      })));
    assert.equal(new Set(lines.map(line => line.length)).size, 1);
  }
});

test('uses independent thresholds and reserves at least one trailing row', async () => {
  const settings = { 'workspaceHover.matrixRowThreshold': 3, 'workspaceHover.matrixLeadingRows': 3,
    'workspaceHover.matrixColumnThreshold': 2, 'workspaceHover.matrixLeadingColumns': 1 };
  const hover = await hoverFor({ size: [6, 5], class: 'double', values: ['1', '2', '6', '10', '20', '60'] }, 'compact', settings);
  assert.deepEqual(hover.text.split('\n').slice(2), ['1 … 10', '2 … 20', '⋮ ⋱  ⋮', '6 … 60']);
  const small = await hoverFor({ size: [2, 2], class: 'double', values: ['1', '2', '3', '4'] }, 'compact', settings);
  assert.deepEqual(small.text.split('\n').slice(2), ['1 3', '2 4']);
});

const classPreview = "obj: 1x1 CWSrc =\n  <a href=\"matlab:helpPopup('CWSrc')\" style=\"font-weight:bold\">CWSrc</a> with properties:";

test('offers a trusted command link for MATLAB class help', async () => {
  const hover = await hoverFor(classPreview, 'compact');
  assert.match(hover.text, /CWSrc with properties:/u);
  assert.ok(!hover.text.includes('<a'));
  assert.equal(hover.help.value, '[Open Class Help](command:matlabConciseOpen.openHoverClassHelp?%5B%22CWSrc%22%5D)');
  assert.deepEqual(hover.help.isTrusted, { enabledCommands: ['matlabConciseOpen.openHoverClassHelp'] });
});

test('cleans only MATLAB debug hover replies', () => {
  let tracker;
  registerDebugHoverCleanup({ debug: { registerDebugAdapterTrackerFactory (type, factory) {
    assert.equal(type, 'matlab');
    tracker = factory.createDebugAdapterTracker();
  } } });
  tracker.onWillReceiveMessage({ type: 'request', command: 'evaluate', seq: 1, arguments: { context: 'hover' } });
  const reply = { type: 'response', command: 'evaluate', success: true, request_seq: 1, body: { result: classPreview, variablesReference: 7 } };
  const watch = { ...reply, request_seq: 2, body: { ...reply.body } };
  tracker.onDidSendMessage(watch);
  tracker.onDidSendMessage(reply);
  assert.equal(reply.body.result, 'obj: 1x1 CWSrc =\n  CWSrc with properties:');
  assert.equal(reply.body.variablesReference, 7);
  assert.equal(watch.body.result, classPreview);
});

test('offers help directly on a class or function name without a workspace value', async () => {
  for (const [name, kind, label] of [['MException', 'class', 'Class'], ['rand', 'function', 'Function']]) {
    const help = await hoverFor(undefined, 'compact', {}, { name, kind });
    assert.equal(help.value, '[Open ' + label + ' Help](command:matlabConciseOpen.openHoverClassHelp?' + encodeURIComponent(JSON.stringify([{ topic: name, kind }])) + ')');
  }
  assert.equal(await hoverFor(undefined, 'compact', {}, { name: 'missing' }), undefined);
});

test('a definition without a declaration still offers built-in class help', async () => {
  const help = await hoverFor(undefined, 'compact', {}, {
    name: 'table',
    resolved: { kind: 'local', source: 'official-definition', file: 'C:/MATLAB/table.m' },
    lookupBuiltinTopic: async name => {
      assert.equal(name, 'table');
      return { kind: 'class', topic: 'table', source: 'builtin' };
    }
  });
  assert.match(help.value, /Open Class Help/u);
});

test('an unresolved built-in class still offers class help', async () => {
  const help = await hoverFor(undefined, 'compact', {}, {
    name: 'table',
    lookupBuiltinTopic: async name => {
      assert.equal(name, 'table');
      return { kind: 'class', topic: 'table', source: 'builtin' };
    }
  });
  assert.equal(help.value, '[Open Class Help](command:matlabConciseOpen.openHoverClassHelp?' +
    encodeURIComponent(JSON.stringify([{ kind: 'class', topic: 'table', source: 'builtin' }])) + ')');
});

test('can hide help links while preserving the variable preview', async () => {
  const settings = { 'help.showInHover': false };
  const hover = await hoverFor(classPreview, 'compact', settings);
  assert.match(hover.text, /CWSrc with properties:/u);
  assert.equal(hover.help, undefined);
  assert.equal(await hoverFor(undefined, 'compact', settings, { name: 'rand', kind: 'function' }), undefined);
});

test('shows a function introduction and syntax above the help action', async () => {
  const summary = { introduction: 'Uniformly distributed random numbers', syntax: 'X = rand' };
  const [text, link] = await hoverFor(undefined, 'compact', {}, { name: 'rand', kind: 'function',
    readSummary: async () => summary });
  assert.equal(text.title, summary.introduction);
  assert.equal(text.text, summary.syntax);
  assert.match(link.value, /Open Function Help/u);
});

test('loads method help using the qualified topic returned by MATLAB', async () => {
  const topic = 'dev.scope.DSOS804A.acquire';
  const [summary, link] = await hoverFor(undefined, 'compact', {}, { name: 'dso.acquire', character: 6, kind: 'function', topic,
    readSummary: async received => { assert.equal(received.topic, topic); return { introduction: 'Acquire once' }; } });
  assert.equal(summary.title, 'Acquire once');
  assert.ok(link.value.includes(encodeURIComponent(JSON.stringify([{ topic, kind: 'function' }]))));
});

test('uses the declared method and class symbols to pass the package-qualified class and file to MATLAB', async () => {
  const fileName = 'D:/test/+dev/+scope/DSOS804A.m';
  const topic = 'dev.scope.DSOS804A.acquire';
  const link = await hoverFor(undefined, 'compact', {}, { name: 'acquire', line: 'function acquire(obj)',
    fileName, topic, character: 10, kind: 'function', declaration: { className: 'dev.scope.DSOS804A', file: fileName },
    symbols: [{ name: 'DSOS804A', kind: 4 }, { name: 'acquire', kind: 5, location: { range: { start: { line: 0 } } } }] });
  assert.ok(link.value.includes(encodeURIComponent(JSON.stringify([{ topic, kind: 'function' }]))));
});

test('uses the shared formatter for table previews in base and debug hovers', async () => {
  const raw = 'T: 1×1 <a href="matlab:helpPopup(\'table\')">table</a> =\n\n    <strong>Bias_mV</strong>\n    <strong>_______</strong>\n       200';
  const expected = 'T: 1×1 table =\n\n    Bias_mV\n    _______\n       200';
  assert.equal((await hoverFor(raw, 'compact')).text, expected);
  let tracker;
  registerDebugHoverCleanup({ debug: { registerDebugAdapterTrackerFactory (_type, factory) {
    tracker = factory.createDebugAdapterTracker();
  } } });
  tracker.onWillReceiveMessage({ type: 'request', command: 'evaluate', seq: 21, arguments: { context: 'hover' } });
  const response = { type: 'response', command: 'evaluate', request_seq: 21, success: true,
    body: { result: raw, variablesReference: 20, type: 'table' } };
  tracker.onDidSendMessage(response);
  assert.deepEqual(response.body, { result: expected, variablesReference: 20, type: 'table' });
});

test('cleans expanded hover children and forgets references when execution resumes', () => {
  let tracker;
  registerDebugHoverCleanup({ debug: { registerDebugAdapterTrackerFactory (_type, factory) { tracker = factory.createDebugAdapterTracker(); } } });
  tracker.onWillReceiveMessage({ type: 'request', command: 'evaluate', seq: 31, arguments: { context: 'hover' } });
  tracker.onDidSendMessage({ type: 'response', command: 'evaluate', request_seq: 31, success: true, body: { result: 'table', variablesReference: 40 } });
  tracker.onWillReceiveMessage({ type: 'request', command: 'variables', seq: 32, arguments: { variablesReference: 40 } });
  const response = { type: 'response', command: 'variables', request_seq: 32, success: true, body: { variables: [
    { name: 'Value', value: '<strong>1</strong>', variablesReference: 41 }
  ] } };
  tracker.onDidSendMessage(response);
  assert.equal(response.body.variables[0].value, '1');
  tracker.onWillReceiveMessage({ type: 'request', command: 'variables', seq: 33, arguments: { variablesReference: 41 } });
  const nested = { ...response, request_seq: 33, body: { variables: [{ value: '<b>2</b>', variablesReference: 0 }] } };
  tracker.onDidSendMessage(nested);
  assert.equal(nested.body.variables[0].value, '2');
  tracker.onDidSendMessage({ type: 'event', event: 'continued' });
  tracker.onWillReceiveMessage({ type: 'request', command: 'variables', seq: 34, arguments: { variablesReference: 40 } });
  const unrelated = { ...nested, request_seq: 34, body: { variables: [{ value: '<b>3</b>' }] } };
  tracker.onDidSendMessage(unrelated);
  assert.equal(unrelated.body.variables[0].value, '<b>3</b>');
});
