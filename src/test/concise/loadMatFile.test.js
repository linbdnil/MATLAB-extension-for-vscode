'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadMatFile } = require('../../workspacebrowser/LoadMatFile');
const { MatlabSession } = require('../../services/matlab/MatlabSession');
const manifest = require('../../../package.json');

function harness (settings = {}, names = ['a', 'b'], existing = []) {
  const calls = { pickers: [], loads: [], opens: [], errors: [] };
  const vscode = {
    workspace: { getConfiguration: () => ({ get: (key, fallback) => settings[key] ?? fallback }) },
    window: {
      showQuickPick: async (items, options) => { calls.pickers.push(options); return options.canPickMany ? [items[0]] : items[0]; },
      showErrorMessage: message => calls.errors.push(message),
      showInformationMessage: () => {}
    }
  };
  const adapter = {
    inspectMatFile: async () => names.map(name => ({ name, size: [1, 1], class: 'double', bytes: 8 })),
    getBaseVariableNames: async () => existing,
    loadMatVariables: async (...args) => calls.loads.push(args),
    openVariable: async (...args) => calls.opens.push(args)
  };
  return { calls, vscode, adapter, run: () => loadMatFile(vscode, adapter, { scheme: 'file', fsPath: 'C:/data.mat' }) };
}

for (const loadMode of ['select', 'all']) {
  for (const afterLoad of ['none', 'open']) {
    test(`${loadMode} loading and ${afterLoad} opening are independent`, async () => {
      const h = harness({ loadMode, afterLoad });
      await h.run();
      const expected = loadMode === 'all' ? ['a', 'b'] : ['a'];
      assert.equal(h.calls.pickers.length, loadMode === 'all' ? 0 : 1);
      assert.deepEqual(h.calls.loads[0][1], expected.map(source => ({ source, target: source })));
      assert.deepEqual(h.calls.opens, afterLoad === 'open' ? expected.map(name => [name, { baseWorkspace: true }]) : []);
      assert.deepEqual(h.calls.errors, []);
    });
  }
}

test('defaults select multiple variables and do not open; manifest agrees', async () => {
  const h = harness();
  await h.run();
  assert.equal(h.calls.pickers.length, 1);
  assert.equal(h.calls.opens.length, 0);
  const settings = manifest.contributes.configuration.find(item => item.title === 'MATLAB Concise Tools').properties;
  assert.equal(settings['matlabConciseOpen.matFiles.loadMode'].default, 'select');
  assert.equal(settings['matlabConciseOpen.matFiles.afterLoad'].default, 'none');
  assert.equal(settings['matlabConciseOpen.matFiles.conflictPolicy'].default, 'overwrite');
});

test('single variable skips picker; empty file does not load', async () => {
  for (const names of [['a'], []]) {
    const h = harness({}, names);
    await h.run();
    assert.equal(h.calls.pickers.length, 0);
    assert.equal(h.calls.loads.length, names.length);
  }
});

test('cancel or empty selection makes no workspace changes', async () => {
  for (const selection of [undefined, []]) {
    const h = harness();
    h.vscode.window.showQuickPick = async () => selection;
    await h.run();
    assert.equal(h.calls.loads.length, 0);
  }
});

test('rename resolves conflicts without prompting and reserves names of other imports', async () => {
  const h = harness({ loadMode: 'all', afterLoad: 'open', conflictPolicy: 'rename' }, ['a', 'a_1'], ['a']);
  await h.run();
  assert.equal(h.calls.pickers.length, 0);
  assert.deepEqual(h.calls.loads[0][1], [{ source: 'a', target: 'a_2' }, { source: 'a_1', target: 'a_1' }]);
  assert.equal(h.calls.opens[0][0], 'a_2');
});

for (const policy of ['overwrite', 'skip', undefined]) {
  test(`conflict policy ${policy ?? 'default overwrite'} is applied before loading`, async () => {
    const h = harness({ loadMode: 'all', conflictPolicy: policy }, ['a', 'b'], ['a']);
    await h.run();
    assert.equal(h.calls.pickers.length, 0);
    {
      assert.equal(h.calls.loads[0][2], policy !== 'skip');
      assert.deepEqual(h.calls.loads[0][1].map(v => v.source), policy === 'skip' ? ['b'] : ['a', 'b']);
    }
  });
}

test('loading failure never opens; opening failure explains data is already loaded', async () => {
  const h = harness({ afterLoad: 'open' }, ['a']);
  h.adapter.loadMatVariables = async () => { throw new Error('load failed'); };
  await h.run();
  assert.equal(h.calls.opens.length, 0);
  h.adapter.loadMatVariables = async () => {};
  h.adapter.openVariable = async () => { throw new Error('editor failed'); };
  await h.run();
  assert.match(h.calls.errors[1], /Loaded a; opening variables failed/);
});

test('adapter escapes paths, guards collisions, and does not invoke openvar', async () => {
  const adapter = new MatlabSession({}, {});
  const expressions = [];
  adapter.getReadyMvm = async () => ({});
  adapter.evaluateInWorkspace = async (_mvm, debugging, expression, outputs) => {
    assert.equal(debugging, false);
    assert.equal(outputs, 0);
    expressions.push(expression);
  };
  await adapter.loadMatVariables("C:/it's/data.mat", [{ source: 'a', target: 'a_1' }]);
  assert.match(expressions[0], /assert\(isempty\(intersect/);
  assert.ok(expressions[0].includes("load('C:/it''s/data.mat','a')"));
  assert.doesNotMatch(expressions[0], /openvar/);
  await adapter.loadMatVariables('C:/data.mat', [{ source: 'a', target: 'a' }], true);
  assert.doesNotMatch(expressions[1], /assert/);
});
