'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  OpenVariableController: Controller,
  getSelectedVariableName
} = require('../../workspacebrowser/OpenVariable');

class OpenVariableController extends Controller {
  constructor (vscode, adapter) {
    super(vscode, adapter, { capture: () => ({}),
      resolve: async () => ({ kind: 'variable', workspace: 'base' }) });
  }
}

function editorFor (text, options = {}) {
  const selection = { isEmpty: options.isEmpty ?? text.length === 0 };
  return {
    document: {
      languageId: options.languageId ?? 'matlab',
      getText: () => text
    },
    selection,
    selections: options.multiple ? [selection, selection] : [selection]
  };
}

test('accepts one trimmed MATLAB identifier', () => {
  assert.equal(getSelectedVariableName(editorFor('  signal_1  ')), 'signal_1');
});

test('rejects unsafe or unsupported selections', () => {
  const invalid = [
    editorFor('', { isEmpty: true }),
    editorFor('obj.field'),
    editorFor('x(1)'),
    editorFor("x');system('bad"),
    editorFor('first\nsecond'),
    editorFor('1value'),
    editorFor('a'.repeat(64)),
    editorFor('value', { multiple: true }),
    editorFor('value', { languageId: 'javascript' })
  ];
  for (const editor of invalid) {
    assert.equal(getSelectedVariableName(editor), undefined);
  }
});

test('controller opens a valid editor selection once', async () => {
  const opened = [];
  const errors = [];
  const vscodeApi = {
    window: {
      activeTextEditor: editorFor('value'),
      showErrorMessage: message => errors.push(message)
    }
  };
  const controller = new OpenVariableController(vscodeApi, {
    async openVariable (name) { opened.push(name); }
  });

  await controller.executeSelection();

  assert.deepEqual(opened, ['value']);
  assert.deepEqual(errors, []);
});

test('controller opens a variable supplied by the official Workspace context', async () => {
  const opened = [];
  const errors = [];
  const vscodeApi = {
    window: {
      showErrorMessage: message => errors.push(message)
    }
  };
  const controller = new OpenVariableController(vscodeApi, {
    async openVariable (name) { opened.push(name); }
  });

  await controller.executeWorkspace('workspaceValue');

  assert.deepEqual(opened, ['workspaceValue']);
  assert.deepEqual(errors, []);
});

test('controller opens the hovered variable or struct field in the base workspace', async () => {
  const opened = [];
  const controller = new OpenVariableController({}, {
    async openVariable (...args) { opened.push(args); }
  });

  await controller.executeHover('value');
  await controller.executeHover('a.b.c');
  await controller.executeHover('a..b');
  await controller.executeHover('a.b(1)');

  assert.deepEqual(opened, [
    ['value', { baseWorkspace: true }],
    ['a.b.c', { baseWorkspace: true }]
  ]);
});

test('controller rejects missing or unsafe Workspace context', async () => {
  const errors = [];
  const opened = [];
  const vscodeApi = {
    window: {
      showErrorMessage: message => errors.push(message)
    }
  };
  const controller = new OpenVariableController(vscodeApi, {
    async openVariable (name) { opened.push(name); }
  });

  await controller.executeWorkspace(undefined);
  await controller.executeWorkspace("x');system('bad");

  assert.deepEqual(opened, []);
  assert.equal(errors.length, 2);
});
