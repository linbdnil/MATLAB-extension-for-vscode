'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createCompletionDecorator } = require('../../services/help/CompletionHelp');

test('adds contextual help to an existing MATLAB completion candidate on demand', async () => {
  const item = { label: 'acquire', kind: 1 };
  const upstream = { items: [item, { label: 'close', kind: 1, documentation: 'Original help' }] };
  const original = { provideCompletionItems: () => upstream };
  const document = { version: 1, lineAt: () => ({ text: 'scope.acq' }), offsetAt: () => 9, getText: () => 'scope.acq' };
  const vscode = {
    CompletionItemKind: { Method: 1, Function: 2, Class: 6 },
    MarkdownString: class {
      appendText (text) { this.value = text; }
      appendMarkdown (text) { this.value = text; }
      appendCodeblock (text) { this.value = text; }
    },
    workspace: { getConfiguration: () => ({ get: () => true }) }
  };
  const resolver = {
    capture: (doc, position, name) => ({ document: doc, position, name }),
    stale: () => false,
    async resolve (request) {
      assert.equal(request.analysisText, 'scope.acquire');
      return { kind: 'method', topic: 'Scope.acquire' };
    }
  };
  let reads = 0;
  const provider = createCompletionDecorator(vscode, async (target) => {
    assert.equal(target.topic, 'Scope.acquire');
    reads++;
    return { introduction: 'Acquire data', syntax: 'data = acquire(scope)' };
  }, resolver, { trace () {}, setStatus () {} })(original);

  assert.equal(await provider.provideCompletionItems(document, { line: 0, character: 9 }), upstream);
  assert.equal(reads, 0);
  assert.equal(item.detail, 'MATLAB method');
  assert.equal(await provider.resolveCompletionItem(item), item);
  assert.equal(item.detail, 'Acquire data');
  assert.equal(reads, 1);
  assert.equal((await provider.resolveCompletionItem(upstream.items[1])).documentation, 'Original help');
});
