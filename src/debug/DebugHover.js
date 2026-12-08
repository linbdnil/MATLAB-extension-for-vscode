'use strict';

// Presentation-only DAP adaptation: clean hover markup, including expanded values.
// Track only hover-originated variable references; do not rewrite ordinary watches.

const { matlabDisplayText } = require('../utils/MatlabDisplayText');

function registerDebugHoverCleanup (vscode) {
  return vscode.debug.registerDebugAdapterTrackerFactory('matlab', {
    createDebugAdapterTracker () {
      const requests = new Map();
      const references = new Set();
      const remember = value => {
        if (Number.isInteger(value) && value > 0) references.add(value);
      };
      return {
        onWillReceiveMessage (message) {
          if (message.type !== 'request') return;
          if ((message.command === 'evaluate' && message.arguments?.context === 'hover') ||
              (message.command === 'variables' && references.has(message.arguments?.variablesReference))) {
            requests.set(message.seq, message.command);
          }
        },
        onDidSendMessage (message) {
          if (message.type === 'event' && ['continued', 'stopped', 'terminated', 'exited'].includes(message.event)) {
            requests.clear();
            references.clear();
            return;
          }
          if (message.type !== 'response' || requests.get(message.request_seq) !== message.command) return;
          requests.delete(message.request_seq);
          if (message.success !== true) return;
          if (message.command === 'evaluate') {
            if (typeof message.body?.result === 'string') message.body.result = matlabDisplayText(message.body.result);
            remember(message.body?.variablesReference);
          } else {
            for (const variable of message.body?.variables ?? []) {
              if (typeof variable.value === 'string') variable.value = matlabDisplayText(variable.value);
              remember(variable.variablesReference);
            }
          }
        }
      };
    }
  });
}

module.exports = { registerDebugHoverCleanup };
