'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { RunToHereController, resolveTarget } = require('../../debug/RunToHere');

const syntax = [[
  ['EXPR', '1', '1', 'true'],
  ['EXPR', '2', '3', 'true'],
  ['EXPR', '4', '5', 'true'],
  ['COMMENT', '6', '6', 'true'],
  ['EXPR', '8', '8', 'true']
], []];

test('targets the start of an assignment and uses forward relocation for non-code lines', () => {
  for (const [line, text, expected] of [[3, '2];', 2], [5, ' 2;', 4]]) {
    const target = resolveTarget(syntax, line, text);
    assert.equal(target.line, expected);
    assert.equal(target.accepts(expected), true);
    assert.equal(target.accepts(line + 1), false);
  }
  for (const [line, text] of [[6, '%% Heading'], [7, '   ']]) {
    const target = resolveTarget(syntax, line, text);
    assert.equal(target.line, line);
    assert.equal(target.accepts(8), true);
    assert.equal(target.accepts(line), false);
  }
  assert.throws(() => resolveTarget([['FUNCTION', '1', '3', 'false'], []], 2, 'a = 2;'),
    /requires a MATLAB script/);
});

function createHarness ({ line = 3, text = '2];', actual = 2, existing = [], run, status = 1, choice, startDebugger } = {}) {
  const file = 'D:/test/probe.m';
  const calls = [];
  const errors = [];
  const warnings = [];
  let pathStatus = status;
  const breakpoints = new Map(existing);
  let listener;
  let frame;
  const adapter = { callMatlab: async evaluate => evaluate() };
  const mvm = {
    getMatlabState: () => 'connected',
    isDebugging: () => false,
    isBusy: () => false,
    on: (event, fn) => {
      assert.equal(event, 'promptChange');
      listener = fn;
      return { dispose: () => { listener = undefined; } };
    },
    async feval (name, count, args) {
      if (name === 'eval') {
        assert.match(args[0], /dbstack/);
        return { result: [JSON.stringify(frame)] };
      }
      if (name === 'mdbfileonpath') {
        assert.deepEqual(args, [file]);
        return { result: [file, pathStatus] };
      }
      if (name === 'addpath' || name === 'cd') {
        assert.deepEqual(args, ['D:/test']);
        pathStatus = 1;
      } else if (name === 'dbstop') {
        const target = args[5]?.includes('matlabConcise_') ? actual : Number(args[3]);
        if (target) breakpoints.set(target, args[5] || '');
      } else if (name === 'dbclear') {
        breakpoints.delete(Number(args[3]));
      } else if (args[1].includes('mtree')) {
        return { result: [JSON.stringify(syntax)] };
      } else {
        return { result: [JSON.stringify([...breakpoints].map(([line, expression]) =>
          ({ line, anonymous: 0, expression: [expression] }))) ] };
      }
      calls.push(name);
    },
    async eval (command) {
      calls.push(command);
      await run?.((line, frameFile = file) => {
        frame = { line, file: frameFile };
        return listener('DEBUG');
      }, breakpoints);
    }
  };
  const debug = { activeDebugSession: startDebugger === undefined ? { type: 'matlab' } : undefined };
  debug.startDebugging = async (_folder, configuration) => {
    if (!await startDebugger(configuration)) return false;
    debug.activeDebugSession = { type: 'matlab' };
    return true;
  };
  const vscode = { debug, window: {
    activeTextEditor: {
      document: {
        languageId: 'matlab', fileName: file, uri: { scheme: 'file' },
        version: 1, lineAt: () => ({ text })
      },
      selection: { active: { line: line - 1 } }
    },
    showWarningMessage: async (...options) => { warnings.push(options); return choice; },
    showErrorMessage: message => errors.push(message)
  } };
  return { controller: new RunToHereController(vscode, adapter, mvm), breakpoints, calls, errors, warnings };
}

test('starts the VS Code debugger for an explicit Run to Here and cleans up if it cannot start', async () => {
  const launches = [];
  const demo = createHarness({ startDebugger: async configuration => { launches.push(configuration); return true; } });
  await demo.controller.execute();
  assert.deepEqual(launches, [{ name: 'MATLAB', type: 'matlab', request: 'launch' }]);
  assert.deepEqual(demo.calls, ['dbstop', 'probe', 'dbclear']);

  const rejected = createHarness({ startDebugger: async () => false });
  await rejected.controller.execute();
  assert.deepEqual(rejected.calls, ['dbstop', 'dbclear']);
  assert.match(rejected.errors[0], /Unable to start the MATLAB debugger/u);
});

test('removes the temporary breakpoint on pause and retains earlier user breakpoints', async () => {
  const demo = createHarness({ existing: [[1, '']], async run (pause, breakpoints) {
    await pause(1);
    assert.equal(breakpoints.has(2), true);
    await pause(2, 'D:/test/helper.m');
    assert.equal(breakpoints.has(2), true);
    await pause(2);
    assert.equal(breakpoints.has(2), false);
  } });
  await demo.controller.execute();
  assert.deepEqual(demo.calls, ['dbstop', 'probe', 'dbclear']);
  assert.deepEqual([...demo.breakpoints], [[1, '']]);
  assert.deepEqual(demo.errors, []);
});

test('cleans up on normal completion and execution failure', async () => {
  for (const run of [undefined, () => { throw new Error('script error'); }]) {
    const demo = createHarness({ run });
    await demo.controller.execute();
    assert.deepEqual(demo.calls, ['dbstop', 'probe', 'dbclear']);
    assert.equal(demo.breakpoints.size, 0);
    assert.deepEqual(demo.errors, run ? ['script error'] : []);
  }
});

test('restores a conditional breakpoint when MATLAB relocates a comment target onto it', async () => {
  const demo = createHarness({ line: 6, text: '% comment', actual: 8, existing: [[8, 'a > 0']] });
  await demo.controller.execute();
  assert.deepEqual(demo.calls, ['dbstop', 'dbstop']);
  assert.deepEqual([...demo.breakpoints], [[8, 'a > 0']]);
  assert.match(demo.errors[0], /conditional breakpoint/);
});

test('does not run from a trailing comment if MATLAB reports no breakpoint', async () => {
  const demo = createHarness({ line: 9, text: '% trailing comment', actual: 0 });
  await demo.controller.execute();
  assert.deepEqual(demo.calls, ['dbstop']);
  assert.equal(demo.breakpoints.size, 0);
  assert.match(demo.errors[0], /could not place a breakpoint/);
});

test('uses the MathWorks path choices for scripts outside the path', async () => {
  for (const [choice, calls] of [
    ['Add to Path', ['addpath', 'dbstop', 'probe', 'dbclear']],
    ['Change Folder', ['cd', 'dbstop', 'probe', 'dbclear']],
    ['Cancel', []]
  ]) {
    const demo = createHarness({ status: 0, choice });
    await demo.controller.execute();
    assert.deepEqual(demo.warnings[0].slice(1), ['Add to Path', 'Change Folder', 'Cancel']);
    assert.deepEqual(demo.calls, calls);
    assert.deepEqual(demo.errors, []);
  }
});

test('only offers to change folder when the current folder shadows the script', async () => {
  const demo = createHarness({ status: 2, choice: 'Cancel' });
  await demo.controller.execute();
  assert.deepEqual(demo.warnings[0].slice(1), ['Change Folder', 'Cancel']);
  assert.deepEqual(demo.calls, []);
});
