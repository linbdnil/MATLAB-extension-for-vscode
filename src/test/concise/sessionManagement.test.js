'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { SessionConnectionState } = require('../../services/matlab/SessionConnectionState');
const { SessionConnectionActions } = require('../../services/matlab/SessionConnectionActions');

const first = { id: '61c01e34-096f-45c4-8b07-d0f1b731f532', pid: 10, startedAt: 'start-1', name: 'First', release: 'R2026b', desktop: true };
const second = { ...first, id: '527c6cc9-08dd-428c-8539-a684bcf2e39c', pid: 11, startedAt: 'start-2', name: 'Second' };

function fixture(current, overrides = {}, timeout = 1000) {
  const state = new SessionConnectionState();
  const calls = [];
  const notify = status => {
    state.updateStatus(status);
    actions.notify(status);
  };
  const actions = new SessionConnectionActions(state, {
    resolve: async identity => { calls.push('resolve'); return identity.id === second.id ? second : first; },
    confirmManagedClose: async () => { calls.push('confirm'); return true; },
    disconnect: async () => { calls.push('disconnect'); },
    prepare: async target => { calls.push('prepare'); state.resetServer(target); },
    connect: async createNew => {
      calls.push(createNew ? 'new' : 'attach');
      notify('connecting');
      notify('connected');
    },
    ...overrides
  }, timeout);
  if (current !== undefined) {
    state.resetServer(current === 'managed' ? undefined : current);
    notify('connecting');
    notify('connected');
  }
  return { state, calls, actions, notify };
}

test('switch verifies the registration, waits for LS disconnect, and excludes repeated operations', async () => {
  const { state, calls, actions, notify } = fixture(first);
  const switching = actions.run(second);
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['resolve', 'disconnect']);
  assert.equal(actions.disconnecting, true);
  assert.equal(state.activeSession.id, first.id);
  await actions.run(second);
  await actions.run('disconnect');
  assert.deepEqual(calls, ['resolve', 'disconnect']);
  notify('disconnected');
  await switching;
  assert.deepEqual(calls, ['resolve', 'disconnect', 'resolve', 'prepare', 'attach']);
  assert.equal(state.activeSession.id, second.id);
  assert.equal(actions.disconnecting, false);
});

test('managed switch can be canceled and proceeds after confirmation and disconnect', async () => {
  let accept = false;
  const { state, calls, actions, notify } = fixture('managed', { confirmManagedClose: async () => accept });
  await actions.run(second);
  assert.equal(state.type, 'Temporary');
  assert.deepEqual(calls, ['resolve']);

  accept = true;
  const switching = actions.run(second);
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['resolve', 'resolve', 'disconnect']);
  notify('disconnected');
  await switching;
  assert.equal(state.activeSession.id, second.id);
});

test('a changed registration cannot close the existing session', async () => {
  const { actions, calls, state } = fixture(first, { resolve: async () => ({ ...second, startedAt: 'different' }) });
  await assert.rejects(actions.run(second), /no longer available/);
  assert.deepEqual(calls, []);
  assert.equal(state.activeSession.id, first.id);
});

test('an unconfirmed disconnect times out without connecting or changing the displayed state', async () => {
  const { actions, calls, state } = fixture(first, {}, 10);
  await assert.rejects(actions.run(second), /disconnection was not confirmed/);
  assert.deepEqual(calls, ['resolve', 'disconnect']);
  assert.equal(state.activeSession.id, first.id);
});

test('a failed onStart attachment remains disconnected without resending Connect or restoring the old target', async () => {
  const { actions, calls, notify, state } = fixture(first, {
    prepare: async target => {
      state.resetServer(target);
      notify('connecting');
      notify('disconnected');
    }
  });
  const switching = actions.run(second);
  await new Promise(setImmediate);
  notify('disconnected');
  await switching;
  assert.deepEqual(calls, ['resolve', 'disconnect', 'resolve']);
  assert.equal(state.status, 'disconnected');
  assert.equal(state.activeSession, undefined);
});

test('legacy New MATLAB Session sends createNew, and explicit Disconnect waits for the status', async () => {
  const { actions, calls, notify, state } = fixture();
  await actions.run('new');
  assert.deepEqual(calls, ['prepare', 'new']);
  assert.equal(state.type, 'Temporary');
  const disconnecting = actions.run('disconnect');
  assert.equal(state.status, 'connected');
  notify('disconnected');
  await disconnecting;
  assert.deepEqual(calls, ['prepare', 'new', 'disconnect']);
  assert.equal(state.status, 'disconnected');
});

function requireWithMocks(filename, mocks) {
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    return Object.hasOwn(mocks, request) ? mocks[request] : originalLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve(filename)];
    return require(filename);
  } finally {
    Module._load = originalLoad;
  }
}

for (const outcome of ['Keep Running', 'Connect Now', 'Registration timeout', 'Launch failure']) {
  test(`Independent creation handles ${outcome}`, async () => {
    const answers = ['Create Independent Session...', 'Browse for MATLAB Executable...', 'Headless', outcome];
    const errors = [];
    const selected = 'C:\\Other MATLAB\\bin\\matlab.exe';
    const { manageSessions } = requireWithMocks('../../services/matlab/ManageSessions', {
      vscode: {
        ProgressLocation: { Notification: 15 },
        window: {
          showQuickPick: async items => {
            const answer = answers.shift();
            return items.find(item => (item.label ?? item) === answer);
          },
          showOpenDialog: async () => [{ scheme: 'file', fsPath: selected }],
          showInputBox: async options => {
            assert.equal(options.validateInput(''), undefined);
            assert.ok(options.validateInput('invalid\nname'));
            return '';
          },
          withProgress: async (_options, work) => await work(),
          showErrorMessage: async message => { errors.push(message); }
        }
      },
      './SessionDiscovery': { discoverMatlabSessions: async () => [] }
    });
    const connected = [];
    let launches = 0;
    await manageSessions(new SessionConnectionState(), {}, {
      localWindows: true,
      create: async (selection, desktop) => {
        launches++;
        assert.deepEqual(selection, { executable: selected, name: '' });
        assert.equal(desktop, false);
        if (outcome === 'Registration timeout') throw new Error('MATLAB did not register in time.');
        if (outcome === 'Launch failure') throw new Error('Could not start MATLAB.');
        return second;
      },
      connect: async session => { connected.push(session.id); }
    });
    assert.equal(launches, 1);
    assert.deepEqual(connected, outcome === 'Connect Now' ? [second.id] : []);
    const failure = { 'Registration timeout': 'MATLAB did not register in time.', 'Launch failure': 'Could not start MATLAB.' }[outcome];
    assert.deepEqual(errors, failure === undefined ? [] : [failure]);
  });
}

test('the user-level entry receives the UUID and launch options and only waits for that UUID', { skip: process.platform !== 'win32' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matlab-session-ux-'));
  t.after(async () => await fs.rm(root, { recursive: true, force: true }));
  const launcher = path.join(root, 'LaunchMATLAB.ps1');
  const directory = 'r2-' + 'a'.repeat(64);
  const scripts = path.join(root, 'versions', directory, 'scripts');
  const executable = path.join(root, 'MATLAB executable.exe');
  const captured = path.join(root, 'args.json');
  await fs.writeFile(executable, '');
  await fs.mkdir(scripts, { recursive: true });
  await fs.writeFile(path.join(root, 'current.json'), JSON.stringify({ schemaVersion: 1, directory }));
  await fs.copyFile(path.resolve(__dirname, '../../../scripts/SessionLauncherEntry.ps1'), launcher);
  await fs.writeFile(path.join(scripts, 'LaunchMATLAB.ps1'), [
    'param([string]$MatlabExe, [string]$Name, [string]$RegistryRoot, [guid]$SessionId, [switch]$Headless)',
    '@{ id = $SessionId.ToString(); executable = $MatlabExe; name = $Name; headless = [bool]$Headless } |',
    '  ConvertTo-Json | Set-Content -LiteralPath (Join-Path $RegistryRoot "args.json") -Encoding UTF8'
  ].join('\n'));
  const { launchPersistentMatlab } = requireWithMocks('../../services/matlab/SessionLauncher', {
    './SessionDiscovery': {
      getSessionRegistryRoot: () => root,
      findMatlabSession: async (registryRoot, id) => {
        assert.equal(registryRoot, root);
        const received = JSON.parse((await fs.readFile(captured, 'utf8')).replace(/^\uFEFF/, ''));
        assert.match(id, /^[a-f0-9-]{36}$/);
        assert.deepEqual(received, { id, executable, name: '-Named "会话"', headless: true });
        return { ...second, id };
      }
    }
  });
  const session = await launchPersistentMatlab(launcher, 'unused', false, root, { executable, name: '-Named "会话"' });
  assert.notEqual(session.id, second.id);
});
