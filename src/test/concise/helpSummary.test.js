'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createHelpSummaryReader, formatHelpSummary, formatCompletionHelp } = require('../../services/help/HelpSummary');
const { MatlabSession } = require('../../services/matlab/MatlabSession');
const { SymbolResolver } = require('../../services/symbols/SymbolResolver');
const path = require('node:path');

const vscode = { MarkdownString: class {
  value = '';
  appendText (text) { this.value += text; }
  appendMarkdown (text) { this.value += text; }
  appendCodeblock (text, language) { this.value += `\n\n\`\`\`${language}\n${text}\n\`\`\`\n`; }
} };

test('shows multiple signatures in hover and completion without repeating the syntax section', async () => {
  const read = createHelpSummaryReader({ getHelpText: async () =>
    'rand - Random numbers\nSyntax\n X = rand\n X = rand(n)\n X = rand(n)\nDescription\n Uniform random numbers.' });
  const summary = await read('rand');
  assert.equal(summary.syntax, 'X = rand\nX = rand(n)');
  for (const formatted of [formatHelpSummary(vscode, summary), formatCompletionHelp(vscode, summary, true)]) {
    assert.match(formatted.value, /```matlab\nX = rand\nX = rand\(n\)\n```/u);
  }
  const completion = formatCompletionHelp(vscode, summary, true).value;
  assert.equal(completion.match(/X = rand\(n\)/gu).length, 1);
  assert.match(completion, /Uniform random numbers/u);
  assert.doesNotMatch(completion, /Syntax/u);
});

test('extracts traditional help signatures and qualified method names, preserving prose', async () => {
  const read = createHelpSummaryReader({ getHelpText: async () =>
    'ACQUIRE Capture data\n [data, time] = acquire(obj, count) captures samples.\n data = dev.Scope.acquire(obj)\n See also plot\n plot(data)' });
  const summary = await read('dev.Scope.acquire');
  assert.equal(summary.syntax, '[data, time] = acquire(obj, count)\ndata = dev.Scope.acquire(obj)');
  assert.match(formatCompletionHelp(vscode, summary, true).value, /captures samples/u);
});

test('does not invent a signature from a title or unrelated example', async () => {
  const read = createHelpSummaryReader({ getHelpText: async () => 'foo - A useful function\n Use bar(x) to prepare data.\n bar(x)' });
  const summary = await read('foo');
  assert.equal(summary.syntax, undefined);
  assert.doesNotMatch(formatCompletionHelp(vscode, summary, true).value, /```/u);
});

test('recognizes localized syntax headings and signatures with no details', async () => {
  const read = createHelpSummaryReader({ getHelpText: async () => 'foo - 示例\n语法\n y = foo(x)' });
  assert.equal((await read('foo')).syntax, 'y = foo(x)');
  assert.match(formatCompletionHelp(vscode, { introduction: 'Example', syntax: 'y = foo(x)' }, true).value, /```matlab/u);
});

test('resolved main function uses full MATLAB help rather than source-only comments', async () => {
  const file = path.resolve('toolbox', 'fftshift.m');
  const resolver = new SymbolResolver({}, {});
  const target = await resolver.functionTarget(file, { declarationNameId: { name: 'fftshift' } });
  assert.equal(target.helpFile, file);
  const adapter = new MatlabSession({}, {});
  adapter.mvm = { getMatlabState: () => 'connected', isDebugging: () => false };
  adapter.evaluateInWorkspace = async (_mvm, _debug, expression) => {
    assert.equal(expression, "help('" + file + "')");
    return { result: ['fftshift - Shift spectrum\nSyntax\n Y = fftshift(X)\n Y = fftshift(X,dim)'] };
  };
  assert.equal((await createHelpSummaryReader(adapter)(target)).syntax, 'Y = fftshift(X)\nY = fftshift(X,dim)');
});

test('normalizes only the Windows drive letter when querying an exact MATLAB help target', async () => {
  const adapter = new MatlabSession({}, {});
  const calls = [];
  adapter.evaluateInWorkspace = async (_mvm, _debug, expression) => {
    calls.push(expression);
    return { result: [expression.includes('>') && expression.startsWith('help(') ? '' : 'Open a file.'] };
  };

  await adapter.getFileHelp('d:\\Research\\ISAC\\+utils\\+log\\openFile.m');
  await adapter.getFileHelp('d:/Research/ISAC/probe.m>localFunction');
  await adapter.getFileHelp('utils.log.openFile');

  assert.deepEqual(calls, [
    "help('D:\\Research\\ISAC\\+utils\\+log\\openFile.m')",
    "help('D:/Research/ISAC/probe.m>localFunction')",
    "char(matlab.internal.help.getMFileHelpText('D:/Research/ISAC/probe.m>localFunction',@fileread,false))",
    "help('utils.log.openFile')"
  ]);
});

test('excludes a MATLAB help fallback banner from hover and completion summaries', async () => {
  const banner = '--- d:\\My Project\\+utils\\+log\\openFile.m not found. Showing help for utils.log.openFile instead. ---';
  const read = createHelpSummaryReader({ getHelpText: async () =>
    banner + '\n\nutils.log.openFile is a function.\n    openFile(path)' });
  const summary = await read({ topic: 'utils.log.openFile' });

  assert.equal(summary.introduction, 'utils.log.openFile is a function.');
  assert.equal(summary.syntax, 'openFile(path)');
  assert.doesNotMatch(formatHelpSummary(vscode, summary).value, /not found/u);
  assert.doesNotMatch(formatCompletionHelp(vscode, summary, false).value, /not found/u);
  assert.equal(await createHelpSummaryReader({ getHelpText: async () => banner })('openFile'), undefined);
});

test('local and class help preserve the exact target and only fall back when help is empty', async () => {
  for (const target of [
    { topic: 'localHelpProbe', helpFile: path.resolve('probe.m') + '>localHelpProbe' },
    { topic: 'pkg.Scope.acquire', method: true, helpFile: path.resolve('Scope.m') + '>acquire' }
  ]) {
    const adapter = new MatlabSession({}, {});
    adapter.mvm = { getMatlabState: () => 'connected', isDebugging: () => false };
    const calls = [];
    const name = target.topic.split('.').at(-1);
    adapter.evaluateInWorkspace = async (_mvm, _debug, expression) => {
      calls.push(expression);
      assert.ok(expression.includes(target.helpFile));
      return { result: [expression.startsWith('help(') ? '' : `Custom help\n y = ${name}(x)`] };
    };
    assert.equal((await createHelpSummaryReader(adapter)(target)).syntax, `y = ${name}(x)`);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].startsWith('help('));
  }
});

test('preview help does not query MATLAB while busy or disconnected', async () => {
  for (const state of ['busy', 'disconnected']) {
    const adapter = new MatlabSession({}, {});
    adapter.mvm = { getMatlabState: () => state === 'busy' ? 'connected' : state,
      isDebugging: () => false, isBusy: () => state === 'busy' };
    adapter.evaluateInWorkspace = assert.fail;
    assert.equal(await createHelpSummaryReader(adapter)({ topic: 'fftshift', helpFile: 'C:/fftshift.m' }), undefined);
  }
});
