'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createDiagnostics } = require('../../services/symbols/Diagnostics');

test('shared diagnostics remain opt-in and retain provider status independently of completion', () => {
  let toggle;
  let created = 0;
  let commandDisposed = false;
  let outputDisposed = false;
  const lines = [];
  const diagnostics = createDiagnostics({
    commands: { registerCommand (name, callback) {
      assert.equal(name, 'matlabConciseOpen.toggleCompletionDiagnostics');
      toggle = callback;
      return { dispose () { commandDisposed = true; } };
    } },
    window: { createOutputChannel () {
      created++;
      return { appendLine: line => lines.push(line), clear: () => { lines.length = 0; },
        show: preserveFocus => assert.equal(preserveFocus, true), dispose () { outputDisposed = true; } };
    } }
  });
  diagnostics.setStatus('Provider', { status: 'waiting' });
  diagnostics.trace('Resolution', { name: 'ignored' });
  assert.equal(created, 0);
  toggle();
  assert.deepEqual(lines, ['Provider {"status":"waiting"}']);
  diagnostics.trace('Resolution', { name: 'connect' });
  assert.equal(lines.at(-1), 'Resolution {"name":"connect"}');
  toggle();
  diagnostics.trace('Resolution', { name: 'ignored' });
  assert.equal(lines.at(-1), 'Diagnostics stopped');
  diagnostics.setStatus('Provider', { status: 'registered' });
  toggle();
  assert.deepEqual(lines, ['Provider {"status":"registered"}']);
  assert.equal(created, 1);
  diagnostics.dispose();
  diagnostics.trace('Resolution', { name: 'ignored' });
  assert.equal(commandDisposed && outputDisposed, true);
});
