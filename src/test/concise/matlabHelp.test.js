'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { registerMatlabHelp } = require('../../services/help/MatlabHelp');

test('opens MathWorks reference pages in a reusable integrated browser tab', async () => {
  const command = 'workbench.action.browser.open';
  const calls = [];
  const closed = [];
  const unrelated = { input: undefined };
  const opened = { input: undefined };
  const group = { tabs: [unrelated], activeTab: unrelated };
  let browser = 'integrated';
  let change;
  const vscode = { env: { openExternal: async uri => { calls.push(['system', uri]); return true; } }, Uri: { parse: value => value }, workspace: {
    registerTextDocumentContentProvider () {},
    onDidChangeConfiguration (listener) { change = listener; },
    getConfiguration () { return { get: () => browser }; }
  }, window: { tabGroups: {
    all: [group], activeTabGroup: group,
    async close (tabs) { closed.push(...tabs); group.tabs = [unrelated]; return true; }
  } }, commands: {
    registerCommand () {}, getCommands: async () => [command], async executeCommand (...args) {
      calls.push(args);
      group.tabs = [unrelated, opened];
      group.activeTab = opened;
    }
  } };
  const help = name => 'https://www.mathworks.com/help/matlab/ref/' + name + '.html';
  const show = registerMatlabHelp(vscode, { getDocumentationUrl: async name => help(name) }, []);
  await show('double.rand');
  await show('mexception');
  assert.deepEqual(calls, ['double.rand', 'mexception'].map(name => [command, {
    url: 'https://www.mathworks.com/help/matlab/ref/' + name + '.html?matlabConciseHelp=1',
    reuseUrlFilter: '**/*matlabConciseHelp=1*'
  }]));
  browser = 'system';
  await change({ affectsConfiguration: () => true });
  assert.deepEqual(closed, [opened]);
  await show('rand');
  assert.deepEqual(calls.at(-1), ['system', help('rand')]);
});

test('reuses the Cursor tab by ID and closes only that tab in system mode', async () => {
  let browser = 'integrated';
  let change;
  const calls = [];
  const prefix = 'cursor.browserView.';
  const vscode = { env: { uriScheme: 'cursor' }, workspace: {
    registerTextDocumentContentProvider () {},
    onDidChangeConfiguration (listener) { change = listener; },
    getConfiguration () { return { get: () => browser }; }
  }, commands: {
    registerCommand () {},
    getCommands: async () => ['newTab', 'getURL', 'navigate', 'closeTab'].map(name => prefix + name),
    async executeCommand (command, ...args) {
      calls.push([command, ...args]);
      if (command.endsWith('.newTab')) return { success: true, browserId: 'matlab-help' };
      if (command.endsWith('.getURL')) return 'https://www.mathworks.com/help/matlab/ref/rand.html';
      if (command.endsWith('.closeTab')) return { success: true };
    }
  } };
  const show = registerMatlabHelp(vscode, { getDocumentationUrl: async name => 'https://www.mathworks.com/help/matlab/ref/' + name + '.html' }, []);
  await show('rand');
  await show('mexception');
  browser = 'system';
  await change({ affectsConfiguration: () => true });
  assert.deepEqual(calls, [
    [prefix + 'newTab', 'https://www.mathworks.com/help/matlab/ref/rand.html'],
    [prefix + 'getURL', 'matlab-help'],
    [prefix + 'navigate', 'https://www.mathworks.com/help/matlab/ref/mexception.html', 'matlab-help'],
    [prefix + 'closeTab', 'matlab-help']
  ]);
});

for (const url of [
  'https://www.mathworks.com/help/releases/R2026b/simulink/slref/example.html?overload=foo+false#examples',
  'https://127.0.0.1:31516/ui/help/helpwin/index.html?topic=C:%5CProject%5CMyClass.m&helpCommandOption=doc'
]) {
  test('browser setting only changes destination for ' + url, async () => {
    let browser = 'integrated';
    const calls = [];
    const vscode = {
      Uri: { parse: value => value },
      env: { openExternal: async value => { calls.push(value); return true; } },
      workspace: {
        registerTextDocumentContentProvider () {}, onDidChangeConfiguration () {},
        getConfiguration: () => ({ get: () => browser })
      },
      commands: {
        registerCommand () {}, getCommands: async () => ['workbench.action.browser.open'],
        executeCommand: async (command, options) => calls.push(options.url)
      }
    };
    const topics = [];
    const show = registerMatlabHelp(vscode, {
      getDocumentationUrl: async topic => { topics.push(topic); return url; },
      getHelpText: async () => { throw new Error('Do not read a help summary to open documentation'); }
    }, []);
    const target = { topic: 'MyClass.method', helpFile: 'C:\\Project\\MyClass.m>method' };
    await show(target);
    browser = 'system';
    await show(target);
    const integrated = new URL(calls[0]);
    integrated.searchParams.delete('matlabConciseHelp');
    const expected = new URL(url);
    assert.equal(integrated.origin + integrated.pathname + integrated.hash, expected.origin + expected.pathname + expected.hash);
    assert.deepEqual([...integrated.searchParams], [...expected.searchParams]);
    assert.equal(calls[1], url);
    assert.deepEqual(topics, [target.helpFile, target.helpFile]);
  });
}

test('a closed Cursor help tab opens a new tab', async () => {
  let closed = false;
  const calls = [];
  const prefix = 'cursor.browserView.';
  const vscode = { env: { uriScheme: 'cursor' }, workspace: {
    registerTextDocumentContentProvider () {}, onDidChangeConfiguration () {},
    getConfiguration () { return { get: () => 'integrated' }; }
  }, commands: {
    registerCommand () {},
    getCommands: async () => ['newTab', 'getURL', 'navigate', 'closeTab'].map(name => prefix + name),
    async executeCommand (command, ...args) {
      calls.push([command, ...args]);
      if (command.endsWith('.newTab')) return { success: true, browserId: closed ? 'next' : 'matlab-help' };
      if (command.endsWith('.getURL')) {
        if (closed) throw new Error('The browser tab is closed.');
        return 'https://www.mathworks.com/help/matlab/ref/rand.html';
      }
    }
  } };
  const show = registerMatlabHelp(vscode, {
    getDocumentationUrl: async name => 'https://www.mathworks.com/help/matlab/ref/' + name + '.html'
  }, []);
  await show('rand');
  closed = true;
  await show('record');
  assert.deepEqual(calls, [
    [prefix + 'newTab', 'https://www.mathworks.com/help/matlab/ref/rand.html'],
    [prefix + 'getURL', 'matlab-help'],
    [prefix + 'newTab', 'https://www.mathworks.com/help/matlab/ref/record.html']
  ]);
});

test('missing integrated browser reports failure instead of substituting a help panel', async () => {
  const vscode = {
    workspace: { registerTextDocumentContentProvider () {}, onDidChangeConfiguration () {},
      getConfiguration: () => ({ get: () => 'integrated' }) },
    commands: { registerCommand () {}, getCommands: async () => [] },
    window: { createWebviewPanel () { assert.fail('Must not substitute a summary'); } }
  };
  const show = registerMatlabHelp(vscode, {
    getDocumentationUrl: async () => 'https://www.mathworks.com/help/matlab/ref/plot.html'
  }, []);
  await assert.rejects(show('plot'), /Unable to open full MATLAB documentation in the integrated browser/);
});
