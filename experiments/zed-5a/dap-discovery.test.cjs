'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { resolveEndpoint, processStarts, workspaceKey } = require('../../scripts/ResolveMATLABDapEndpoint.cjs');
const { options } = require('../../scripts/LaunchMATLABLanguageServer.cjs');

test('discovers only the current workspace and verifies LS identity across restarts', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'matlab-dap-test-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const project = await workspaceKey(base);
  const other = path.join(project, 'other');
  await fs.mkdir(other);
  const old = { port: 32001, token: 'a'.repeat(64) };
  const fresh = { port: 32002, token: 'b'.repeat(64) };
  const starts = new Map([[101, 'first'], [201, 'other']]);
  const addRecord = async (pid, startedAt, workspace, endpoint) => {
    await fs.writeFile(path.join(base, randomUUID() + '.json'),
      JSON.stringify({ version: 1, pid, startedAt, workspace, ...endpoint }));
  };
  const find = async () => await resolveEndpoint(base, base, async () => starts);

  await addRecord(101, 'first', project, old);
  await addRecord(201, 'other', other, fresh);
  assert.deepEqual(await find(), old);
  starts.set(101, 'reused-pid');
  await assert.rejects(find(), /No MATLAB DAP endpoint/);
  starts.set(102, 'restart');
  await addRecord(102, 'restart', project, fresh);
  assert.deepEqual(await find(), fresh);
  starts.set(103, 'second');
  await addRecord(103, 'second', project, old);
  await assert.rejects(find(), /Multiple MATLAB language servers/);
});

test('Windows checks process start time without opening a DAP connection', { skip: process.platform !== 'win32' }, async () => {
  const starts = await processStarts([process.pid]);
  assert.match(starts.get(process.pid), /^\d{4}-\d{2}-\d{2}T/);
});

test('launcher discovery is opt-in and reuses the selected MATLAB session', () => {
  const selection = '--sessionName=Zed DAP test';
  assert.equal(options([selection]).dapDiscovery, undefined);
  assert.equal(options([selection, '--dap-discovery']).sessionName, 'Zed DAP test');
  assert.equal(options([selection, '--dap-discovery']).dapDiscovery, true);
  assert.throws(() => options([selection, '--dap-discovery', '--dap-discovery']), /Usage:/);
});
