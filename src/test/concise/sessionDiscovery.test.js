'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { discoverMatlabSessions, findMatlabSession } = require('../../services/matlab/SessionDiscovery');
const { waitForMatlabRegistration } = require('../../services/matlab/SessionLauncher');

const sessionRecord = {
  schemaVersion: 1,
  id: 'd1724f6a-91dd-4da1-821c-e287f266aac0',
  name: 'QY experiment',
  pid: 101,
  release: 'R2026b',
  endpoint: 'https://localhost:31516/messageservice/async',
  desktop: true,
  ownership: 'independent',
  startedAt: '2026-12-08T06:48:18.0175532Z'
};

async function makeRegistry(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matlab-session-discovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function writeSession(root, record, metadata = JSON.stringify(record)) {
  const directory = path.join(root, 'sessions', `session-${record.id}`);
  await fs.mkdir(directory, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(directory, 'session.json'), metadata),
    fs.writeFile(path.join(directory, 'certificate.pem'), 'sample certificate'),
    fs.writeFile(path.join(directory, 'apikey'), 'sample key')
  ]);
  return directory;
}

test('lists only complete, local registrations tied to the exact MATLAB process', async t => {
  const root = await makeRegistry(t);
  const valid = await writeSession(root, sessionRecord);
  const reusedPid = { ...sessionRecord, id: '77020c17-cc28-43a0-8a81-469c5e6ceed1', pid: 102 };
  const untrustedEndpoint = {
    ...sessionRecord, id: '2d94dc61-0b57-43ee-94dd-f84e107ee05a', pid: 103,
    endpoint: 'https://localhost@remote.example/messageservice/async'
  };
  const malformed = { ...sessionRecord, id: '57c661a5-7271-4d2c-9631-94f91b5f2738', pid: 104 };
  const incomplete = { ...sessionRecord, id: 'b6ac4890-3ec7-49d1-a160-c8221f961723', pid: 105 };
  await Promise.all([
    writeSession(root, reusedPid),
    writeSession(root, untrustedEndpoint),
    writeSession(root, malformed, '{'),
    fs.mkdir(path.join(root, 'sessions', `session-${incomplete.id}`))
  ]);

  const snapshot = async () => new Map([
    [101, sessionRecord.startedAt],
    [102, '2026-12-08T06:48:18.0175533Z'],
    [103, sessionRecord.startedAt],
    [104, sessionRecord.startedAt],
    [105, sessionRecord.startedAt]
  ]);
  const sessions = await discoverMatlabSessions(root, snapshot);
  const { schemaVersion, ...expectedSession } = sessionRecord;
  assert.deepEqual(sessions, [{
    ...expectedSession,
    certificatePath: path.join(valid, 'certificate.pem'),
    apiKeyPath: path.join(valid, 'apikey')
  }]);
});

test('discovers headless sessions and skips records without a boolean desktop value', async t => {
  const root = await makeRegistry(t);
  await writeSession(root, { ...sessionRecord, desktop: false });
  await writeSession(root, {
    ...sessionRecord, id: 'e2724f6a-91dd-4da1-821c-e287f266aac0', pid: 102, desktop: 'false'
  });
  const snapshot = async () => new Map([[101, sessionRecord.startedAt], [102, sessionRecord.startedAt]]);
  const sessions = await discoverMatlabSessions(root, snapshot);
  assert.deepEqual(sessions.map(({ pid, desktop }) => ({ pid, desktop })), [{ pid: 101, desktop: false }]);
});

test('skips process enumeration when the registry is missing', async t => {
  const root = await makeRegistry(t);
  const sessions = await discoverMatlabSessions(root, () => assert.fail('process enumeration'));
  assert.deepEqual(sessions, []);
});

test('looks up the requested registration even with another valid session in the registry', async t => {
  const root = await makeRegistry(t);
  await writeSession(root, sessionRecord);
  const target = { ...sessionRecord, id: '9a29c2fa-14d3-497f-8bcf-158efec9cdeb', pid: 105, desktop: false };
  await writeSession(root, target);
  const processes = async () => new Map([[101, sessionRecord.startedAt], [105, target.startedAt]]);
  assert.equal((await findMatlabSession(root, target.id, processes)).pid, target.pid);
  assert.equal(await findMatlabSession(root, target.id, async () => new Map([[101, sessionRecord.startedAt]])), undefined);
});

test('times out without choosing another registered MATLAB session', async t => {
  const root = await makeRegistry(t);
  await writeSession(root, sessionRecord);
  await assert.rejects(waitForMatlabRegistration(root, '1d73c794-2cc9-43f1-890d-d1fd8d0f9629', 15), /did not register in time/);
});
