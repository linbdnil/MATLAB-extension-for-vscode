'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SectionDebugRunner, mapDebugMessage } = require('../../services/sections/execution/SectionDebug');

const source = '%% before\nx=100;\n%% current\nx=helper(x);\n%% after\nx=999;\nfunction y=helper(x)\ny=x+1;\nend';
const args = ['original.m', 'original.m', source, 3, 4, -1, 'mct', '', false, false];

test('DAP mapping returns original source and line while preserving real called-function frames', () => {
  const state = { original: path.resolve('project/original.m'), temp: path.resolve('project/matlabConciseSection_abc.m') };
  const message = { body: { stackFrames: [
    { id: 3, name: 'matlabConciseSection_abc>helper', line: 8, source: { path: state.temp, sourceReference: 15 } },
    { id: 4, name: 'other', line: 2, source: { path: path.resolve('other.m') } }
  ] } };
  mapDebugMessage(message, state);
  assert.deepEqual(message.body.stackFrames[0], { id: 3, name: 'original>helper', line: 8,
    source: { path: state.original, sourceReference: 0, name: 'original.m' } });
  assert.equal(message.body.stackFrames[1].source.path, path.resolve('other.m'));
});

async function harness (t, { fail = false, hold = false, code = source, activeSession = true, breakpointLines } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'matlab-section-test-'));
  t.after(async () => { await fs.rm(directory, { recursive: true, force: true }); });
  const original = path.join(directory, 'original.m');
  await fs.writeFile(original, code);
  const document = { uri: { scheme: 'file' }, fileName: original, getText: () => code };
  const listeners = {};
  const listen = name => callback => { listeners[name] = callback; return { dispose () { delete listeners[name]; } }; };
  const requests = [];
  let release;
  let enter;
  const entered = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const session = { type: 'matlab', id: 'session', async customRequest (name, args) {
    requests.push([name, args]);
    return { breakpoints: args.breakpoints.map(bp => ({ ...bp, verified: true })) };
  } };
  const bp = (line, props = {}) => ({ enabled: true, location: { uri: { fsPath: original }, range: { start: { line: line - 1 } } }, ...props });
  const warnings = [];
  let starts = 0;
  const vscode = {
    debug: {
      activeDebugSession: activeSession ? session : undefined,
      async startDebugging () { starts++; this.activeDebugSession = session; return true; },
      breakpoints: [bp(2), bp(4, { condition: 'x>0' }), bp(8), bp(9, { enabled: false })],
      registerDebugAdapterTrackerFactory: () => ({ dispose () {} }),
      onDidChangeBreakpoints: listen('breakpoints'), onDidTerminateDebugSession: listen('terminated')
    },
    workspace: { onDidChangeTextDocument: listen('document'), onDidSaveTextDocument: listen('save'),
      onDidOpenTextDocument: listen('open'), onDidCloseTextDocument: listen('close') },
    window: { showWarningMessage: text => warnings.push(text) }
  };
  if (breakpointLines) vscode.debug.breakpoints = breakpointLines.map(line => bp(line));
  const mvm = {
    isDebugging: () => false, isBusy: () => false, getMatlabState: () => 'connected',
    interrupt () { release(); },
    async feval (name, count, args, user, removed) {
      if (name === 'dbclear') return;
      if (name === 'evalin') {
        assert.match(args[1], /TmpFilePath.get\('mct'\)/);
        return { result: [path.join(directory, 'helper.m')] };
      }
      assert.equal(name, 'matlab.internal.editor.evaluateCode');
      assert.equal(args[2], code);
      assert.equal(args[6], 'mct');
      assert.equal(user, true);
      if (runner.state.breakpointsSet) assert.equal(await fs.readFile(runner.state.temp, 'utf8'), code);
      else {
        await assert.rejects(fs.stat(runner.state.temp), { code: 'ENOENT' });
        await fs.writeFile(runner.state.temp, code);
      }
      enter();
      if (hold) await gate;
      if (fail) throw new Error('Execution failed');
      return {};
    }
  };
  const adapter = { callMatlab: fn => fn() };
  const runner = new SectionDebugRunner(vscode, adapter);
  t.after(() => runner.dispose());
  return { runner, adapter, document, mvm, directory, original, requests, listeners, vscode, warnings, entered, release, code, getStarts: () => starts };
}

test('mirrors enabled source breakpoints and retains the MATLAB helper on success and error', async t => {
  for (const fail of [false, true]) {
    const h = await harness(t, { fail });
    const running = h.runner.run(h.document, args, h.mvm);
    if (fail) await assert.rejects(running, /Execution failed/); else await running;
    assert.deepEqual(h.requests[0][1].breakpoints.map(bp => [bp.line, bp.condition]), [[2, undefined], [4, 'x>0'], [8, undefined]]);
    assert.deepEqual(await fs.readdir(h.directory), ['helper.m', 'original.m']);
    assert.equal(await fs.readFile(h.original, 'utf8'), source);
    assert.equal(h.adapter.sectionDebugSource, undefined);
    assert.deepEqual(h.listeners, {});
  }
});

test('releases state and allows retry after initial breakpoint synchronization fails', async t => {
  const h = await harness(t);
  const session = h.vscode.debug.activeDebugSession;
  const original = session.customRequest;
  session.customRequest = async () => { throw new Error('Breakpoint sync failed'); };
  await assert.rejects(h.runner.run(h.document, args, h.mvm), /Breakpoint sync failed/);
  assert.equal(h.runner.state, undefined);
  assert.equal(h.adapter.sectionDebugSource, undefined);
  assert.deepEqual(h.listeners, {});
  session.customRequest = original;
  await h.runner.run(h.document, args, h.mvm);
});

test('rewrites stale helper text and leaves identical text untouched', async t => {
  for (const existing of [source, '% stale']) {
    const h = await harness(t);
    const helper = path.join(h.directory, 'helper.m');
    await fs.writeFile(helper, existing);
    await fs.utimes(helper, 1000, 1000);
    await h.runner.run(h.document, args, h.mvm);
    assert.equal(await fs.readFile(helper, 'utf8'), source);
    assert.equal((await fs.stat(helper)).mtimeMs === 1000000, existing === source);
  }
});

test('updates temporary breakpoints during execution and retains file until evaluation completes', async t => {
  const h = await harness(t, { hold: true });
  const running = h.runner.run(h.document, args, h.mvm);
  await h.entered;
  const temp = h.runner.state.temp;
  const removed = h.vscode.debug.breakpoints[1];
  h.vscode.debug.breakpoints = [];
  h.listeners.breakpoints({ added: [], changed: [], removed: [removed] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.requests.at(-1)[1].breakpoints, []);
  assert.ok(await fs.stat(temp));
  h.release();
  await running;
  assert.ok(await fs.stat(temp));
});

test('editing source keeps the snapshot running, freezes original breakpoints and cleans up on completion', async t => {
  const h = await harness(t, { hold: true });
  const running = h.runner.run(h.document, args, h.mvm);
  await h.entered;
  const temp = h.runner.state.temp;
  const snapshot = await fs.readFile(temp, 'utf8');
  const requestCount = h.requests.length;
  let interrupts = 0;
  h.mvm.interrupt = () => { interrupts++; };
  h.document.getText = () => source + '\n% edit';
  h.listeners.document({ document: h.document, contentChanges: [{}] });
  assert.equal(interrupts, 0);
  assert.equal(h.runner.state.sourceChanged, true);
  assert.equal(h.runner.state.stopped, undefined);
  assert.deepEqual(h.warnings, []);
  h.listeners.breakpoints({ added: [], changed: h.vscode.debug.breakpoints, removed: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.requests.length, requestCount);
  assert.equal(await fs.readFile(temp, 'utf8'), snapshot);
  const message = { body: { stackFrames: [{ name: 'snapshot', line: 4, source: { path: temp } }] } };
  mapDebugMessage(message, h.runner.state);
  assert.equal(message.body.stackFrames[0].source.path, temp);
  h.release();
  await running;
  assert.deepEqual(await fs.readdir(h.directory), ['helper.m', 'original.m']);
});

test('edits and saves keep the snapshot running or paused; restoring exact text restores mapping', async t => {
  for (const paused of [false, true]) {
    const h = await harness(t, { hold: true });
    const running = h.runner.run(h.document, args, h.mvm);
    await h.entered;
    let stops = 0;
    const stop = () => { stops++; h.release(); };
    h.mvm.isDebugging = () => paused;
    h.mvm.interrupt = () => { assert.equal(paused, false); stop(); };
    h.mvm.eval = async command => { assert.equal(command, 'dbquit'); stop(); };
    const save = h.listeners.save;
    save({ ...h.document, fileName: path.join(h.directory, 'other.m'), getText: () => 'other' });
    save(h.document);
    assert.equal(stops, 0);
    h.document.getText = () => source + '\n% edit';
    save(h.document);
    save(h.document);
    assert.equal(h.runner.state.sourceChanged, true);
    h.listeners.close(h.document);
    h.listeners.open({ ...h.document, getText: () => source });
    assert.equal(h.runner.state.sourceChanged, false);
    assert.equal(stops, 0);
    h.release();
    await running;
    assert.deepEqual(await fs.readdir(h.directory), ['helper.m', 'original.m']);
  }
});

test('blank copy synchronizes retained breakpoints without starting DAP and keeps the snapshot across saves', async t => {
  const h = await harness(t, { activeSession: false });
  const calls = [];
  const placed = [];
  let folder;
  let file;
  h.mvm.feval = async (name, count, values) => {
    calls.push(name);
    if (name === 'evalc') {
      assert.match(values[0], /findOpenDocument/);
      assert.match(values[0], /\.Modified/);
      assert.ok(values[0].includes(file));
      return { result: ['safe\n'] };
    }
    if (name === 'evalin') return { result: [JSON.stringify(values[1].includes('dbstatus(') ? placed.map(bp => Number(bp[3])) : { ranges: [7, 9] })] };
    if (name === 'dbstop') placed.push(values);
    if (name === 'addpath') folder = values[0];
    if (name === 'which') {
      file = path.join(folder, values[0] + '.m');
      return { result: [file] };
    }
  };
  h.mvm.eval = async (name, user) => {
    assert.equal(name, path.basename(file, '.m'));
    assert.equal(user, true);
    assert.equal(await fs.readFile(file, 'utf8'), '\n\n%% current\nx=helper(x);\n\n\nfunction y=helper(x)\ny=x+1;\nend');
    assert.deepEqual(placed, [['in', file, 'at', '4', 'if', 'x>0'], ['in', file, 'at', '8']]);
    assert.deepEqual(h.requests, []);
    h.document.getText = () => '% changed';
    h.listeners.save(h.document);
    const frame = { source: { path: file } };
    mapDebugMessage({ body: { stackFrames: [frame] } }, h.runner.state);
    assert.equal(frame.source.path, file);
    assert.equal(h.runner.state.stopped, undefined);
    assert.ok(!calls.includes('evalc'));
  };
  await h.runner.run(h.document, args, h.mvm, { start: 2, end: 3 });
  assert.deepEqual(calls, ['evalin', 'addpath', 'which', 'dbstop', 'dbstop', 'evalin', 'dbclear', 'evalc', 'rmpath']);
  assert.equal(h.getStarts(), 0);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  await assert.rejects(fs.stat(folder), { code: 'ENOENT' });
  assert.deepEqual(h.warnings, []);
});

for (const extra of ['directory', 'file', 'cleanup error', 'modified document', 'saved edit', 'editor error', 'disconnect', 'still paused']) {
  test(`blank copy cleanup handles ${extra} separately`, async t => {
    const h = await harness(t, { breakpointLines: [] });
    const notices = [];
    h.vscode.window.showInformationMessage = message => notices.push(message);
    let folder;
    let file;
    let editorRequests = 0;
    let onState;
    h.mvm.on = (_event, listener) => {
      onState = listener;
      return { dispose () { onState = undefined; } };
    };
    h.mvm.feval = async (name, count, values) => {
      if (name === 'evalin') return { result: [JSON.stringify({ ranges: [7, 9] })] };
      if (name === 'evalc') {
        editorRequests++;
        if (extra === 'editor error') throw new Error('Editor failed');
        return { result: [extra === 'modified document' ? '' : 'safe'] };
      }
      if (name === 'addpath') folder = values[0];
      if (name === 'which') {
        file = path.join(folder, values[0] + '.m');
        return { result: [file] };
      }
    };
    const contents = 'test output';
    let output;
    h.mvm.eval = async () => {
      if (extra === 'cleanup error') {
        await fs.unlink(file);
        await fs.rmdir(folder);
        return;
      }
      if (extra === 'disconnect') {
        onState('connected', 'disconnected');
        onState('disconnected', 'connected');
      }
      if (extra === 'still paused') h.mvm.isDebugging = () => true;
      if (extra === 'saved edit') await fs.writeFile(file, contents);
      if (['modified document', 'saved edit', 'editor error', 'disconnect', 'still paused'].includes(extra)) {
        t.after(async () => { await fs.unlink(file); await fs.rmdir(folder); });
        return;
      }
      if (extra === 'directory') await fs.mkdir(path.join(folder, 'data'));
      output = extra === 'directory' ? path.join(folder, 'data', 'output.log') : path.join(folder, 'output.log');
      await fs.writeFile(output, contents);
      t.after(async () => {
        await fs.unlink(output);
        if (extra === 'directory') await fs.rmdir(path.dirname(output));
        await fs.rmdir(folder);
      });
    };
    await h.runner.run(h.document, args, h.mvm, { start: 2, end: 3 });
    assert.equal(h.runner.state, undefined);
    assert.equal(onState, undefined);
    if (['modified document', 'saved edit', 'editor error', 'disconnect', 'still paused'].includes(extra)) {
      const retained = await fs.readFile(file, 'utf8');
      assert.equal(retained, extra === 'saved edit' ? contents : '\n\n%% current\nx=helper(x);\n\n\nfunction y=helper(x)\ny=x+1;\nend');
      assert.equal(editorRequests, ['disconnect', 'still paused'].includes(extra) ? 0 : 1);
      if (extra === 'editor error') assert.match(h.warnings[0], /Editor failed/);
      else assert.deepEqual(h.warnings, []);
      return;
    }
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    if (extra === 'cleanup error') {
      assert.deepEqual(notices, []);
      assert.equal(h.warnings.length, 1);
      assert.match(h.warnings[0], /Unable to clean up the MATLAB section copy: ENOENT/);
    } else {
      assert.deepEqual(h.warnings, []);
      assert.equal(notices.length, 1);
      assert.ok(notices[0].endsWith(folder));
      assert.equal(await fs.readFile(output, 'utf8'), contents);
    }
  });
}

test('a missing breakpoint status response releases the section without executing it', async t => {
  const h = await harness(t, { breakpointLines: [4] });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let enteredQuery;
  const entered = new Promise(resolve => { enteredQuery = resolve; });
  const cleanup = [];
  let folder;
  h.mvm.feval = async (name, count, values) => {
    if (name === 'addpath') folder = values[0];
    if (name === 'which') return { result: [path.join(folder, values[0] + '.m')] };
    if (name === 'evalin') {
      if (!values[1].includes('dbstatus(')) return { result: [JSON.stringify({ ranges: [7, 9] })] };
      enteredQuery();
      return await new Promise(() => {});
    }
    if (name === 'dbclear' || name === 'rmpath') cleanup.push(name);
  };
  h.mvm.eval = assert.fail;
  h.mvm.interrupt = assert.fail;
  const running = h.runner.run(h.document, args, h.mvm, { start: 2, end: 3 });
  const rejected = assert.rejects(running, /Read temporary breakpoints: MATLAB did not respond/);
  await entered;
  t.mock.timers.tick(10000);
  await rejected;
  assert.equal(h.runner.state, undefined);
  assert.deepEqual(cleanup, ['dbclear', 'rmpath']);
  await assert.rejects(fs.stat(folder), { code: 'ENOENT' });
});

test('a save delivered during natural completion does not interrupt MATLAB cleanup', async t => {
  const h = await harness(t, { hold: true });
  const running = h.runner.run(h.document, args, h.mvm);
  await h.entered;
  const save = h.listeners.save;
  const feval = h.mvm.feval.bind(h.mvm);
  let clears = 0;
  h.mvm.interrupt = assert.fail;
  h.mvm.feval = async (name, ...args) => {
    if (name === 'dbclear') {
      clears++;
      h.document.getText = () => source + '\n% edit';
      save(h.document);
    }
    return feval(name, ...args);
  };
  h.release();
  await running;
  assert.equal(clears, 1);
  assert.deepEqual(await fs.readdir(h.directory), ['helper.m', 'original.m']);
});

test('debug adapter termination leaves section completion to the active MATLAB request', async t => {
  for (const staleDebugState of [true, false]) {
    const h = await harness(t, { hold: true });
    const running = h.runner.run(h.document, args, h.mvm);
    await h.entered;
    h.mvm.isDebugging = () => staleDebugState;
    h.mvm.eval = assert.fail;
    h.mvm.interrupt = assert.fail;
    h.listeners.terminated?.(h.vscode.debug.activeDebugSession);
    assert.equal(h.runner.state.stopped, undefined);
    h.release();
    await running;
    assert.equal(h.runner.state, undefined);
  }
});

test('explicit stop still interrupts snapshot execution', async t => {
  const h = await harness(t, { hold: true });
  const running = h.runner.run(h.document, args, h.mvm);
  await h.entered;
  const rejected = assert.rejects(running, /stopped/);
  h.runner.stop();
  await rejected;
  assert.deepEqual(await fs.readdir(h.directory), ['helper.m', 'original.m']);
});

test('delegates file creation to MATLAB when no breakpoints are enabled', async t => {
  const breakpointLines = [];
    const h = await harness(t, { activeSession: false, breakpointLines });
    await h.runner.run(h.document, args, h.mvm);
    assert.equal(h.getStarts(), 0);
    assert.deepEqual(h.requests, []);
});

test('starts debugging on demand for a retained breakpoint', async t => {
  const h = await harness(t, { activeSession: false, breakpointLines: [4] });
  await h.runner.run(h.document, args, h.mvm);
  assert.equal(h.getStarts(), 1);
  assert.equal(h.requests[0][1].breakpoints[0].line, 4);
});

test('can add a breakpoint to a running section that started without a debug session', async t => {
  const h = await harness(t, { activeSession: false, breakpointLines: [], hold: true });
  const running = h.runner.run(h.document, args, h.mvm);
  await h.entered;
  assert.equal(h.getStarts(), 0);
  const added = { enabled: true, location: { uri: { fsPath: h.original }, range: { start: { line: 3 } } } };
  h.vscode.debug.breakpoints.push(added);
  h.listeners.breakpoints({ added: [added], changed: [], removed: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.getStarts(), 1);
  assert.equal(h.requests[0][1].breakpoints[0].line, 4);
  h.release();
  await running;
});
