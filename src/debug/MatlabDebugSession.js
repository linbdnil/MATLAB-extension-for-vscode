'use strict';

async function ensureMatlabDebugSession (vscode) {
  const current = vscode.debug.activeDebugSession;
  if (current?.type === 'matlab') return current;

  if (!await vscode.debug.startDebugging(undefined, { name: 'MATLAB', type: 'matlab', request: 'launch' })) {
    throw new Error('Unable to start the MATLAB debugger.');
  }
  const started = vscode.debug.activeDebugSession;
  if (started?.type !== 'matlab') throw new Error('The MATLAB debug session is not available.');
  return started;
}

module.exports = { ensureMatlabDebugSession };
