'use strict';

// Shared by resolution and completion. Toggling a UI feature must not replace
// the resolver's logger. Keep the existing command/channel names for users.
function createDiagnostics (vscode) {
  let output;
  let enabled = false;
  const statuses = new Map();
  function trace (event, details) {
    if (enabled) output.appendLine(event + (details ? ' ' + JSON.stringify(details) : ''));
  }
  const command = vscode.commands.registerCommand('matlabConciseOpen.toggleCompletionDiagnostics', () => {
    enabled = !enabled;
    if (!enabled) { output?.appendLine('Diagnostics stopped'); return; }
    output ??= vscode.window.createOutputChannel('MATLAB Completion Diagnostics');
    output.clear();
    for (const [name, details] of statuses) trace(name, details);
    output.show(true);
  });
  return {
    trace,
    setStatus (name, details) { statuses.set(name, details); },
    dispose () { enabled = false; command.dispose(); output?.dispose(); }
  };
}

module.exports = { createDiagnostics };
