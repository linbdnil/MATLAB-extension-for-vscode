'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

test('Close Project waits for MATLAB and reports its result', async () => {
  const commands = new Map();
  const notifications = new Map();
  const errors = [];
  const telemetry = [];
  const contextUpdates = [];
  const disposable = { dispose () {} };
  const vscode = {
    commands: {
      executeCommand: (...args) => contextUpdates.push(args),
      registerCommand: (name, handler) => {
        commands.set(name, handler);
        return disposable;
      }
    },
    window: {
      createStatusBarItem: () => ({ ...disposable, show () {}, hide () {} }),
      showErrorMessage: message => errors.push(message)
    }
  };
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    return request === 'vscode' ? vscode : originalLoad.call(this, request, parent, isMain);
  };
  let MatlabProjectService;
  try {
    MatlabProjectService = require('../../services/projects/MatlabProjectService').default;
  } finally {
    Module._load = originalLoad;
  }

  let finishClose;
  const service = new MatlabProjectService(
    {
      onNotification: (name, handler) => {
        notifications.set(name, handler);
        return disposable;
      }
    },
    {
      on: () => disposable,
      getMatlabState: () => 'connected',
      feval: (...args) => {
        assert.deepEqual(args, ['matlabls.project.closeProject', 0, []]);
        return new Promise(resolve => { finishClose = resolve; });
      }
    },
    { logEvent: event => telemetry.push(event) }
  );

  try {
    const { default: Notification } = require('../../notifications/Notifications');
    notifications.get(Notification.ProjectOpened)({ name: 'Test Project' });
    const closeProject = commands.get('matlab.project.close');
    const failedClose = closeProject();
    assert.deepEqual(telemetry, []);
    finishClose({ error: { msg: 'Unable to close project' } });
    await failedClose;
    assert.deepEqual(errors, ['Unable to close project']);
    assert.deepEqual(telemetry, []);
    assert.deepEqual(contextUpdates.at(-1), ['setContext', 'matlab.project.isOpen', true]);

    const successfulClose = closeProject();
    assert.deepEqual(telemetry, []);
    finishClose({ result: [] });
    await successfulClose;
    assert.equal(telemetry.length, 1);
    assert.equal(telemetry[0].data.action_type, 'projectClosed');
    notifications.get(Notification.ProjectClosed)();
    assert.deepEqual(contextUpdates.at(-1), ['setContext', 'matlab.project.isOpen', false]);
  } finally {
    service.dispose();
  }
});
