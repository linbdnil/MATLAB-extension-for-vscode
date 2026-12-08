'use strict';

async function restoreEditorFocus (vscode, editor) {
  if (vscode.window.activeTextEditor === editor) {
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  }
}

async function runSelectedCode (vscode) {
  const editor = vscode.window.activeTextEditor;
  if (editor?.document.languageId !== 'matlab' || editor.selections.length !== 1 || editor.selection.isEmpty) return;
  try {
    await vscode.commands.executeCommand('matlab.runSelection');
  } finally {
    await restoreEditorFocus(vscode, editor);
  }
}

async function runCurrentLine (vscode, adapter, controller, terminalService) {
  const editor = vscode.window.activeTextEditor;
  if (editor?.document.languageId !== 'matlab' || editor.selections.length !== 1 || !editor.selection.isEmpty) return;
  const text = editor.document.lineAt(editor.selection.active.line).text;
  if (!text.trim() || text.trimStart().startsWith('%')) return;
  if (controller?.canUseTemporaryScript(editor)) {
    try {
      await controller.executeLine();
    } finally {
      await restoreEditorFocus(vscode, editor);
    }
    return;
  }
  let openedTerminal = false;
  try {
    openedTerminal = true;
    await terminalService.openTerminalOrBringToFront();
    const mvm = await adapter.getReadyMvm();
    if (mvm.isDebugging()) return;
    const commandWindow = terminalService.getCommandWindow?.();
    if (typeof commandWindow?.insertCommandForEval !== 'function') throw new Error('The MathWorks Command Window is unavailable.');
    commandWindow.insertCommandForEval(text);
  } catch (error) {
    void vscode.window.showErrorMessage(error.message);
  } finally {
    if (openedTerminal) await restoreEditorFocus(vscode, editor);
  }
}

module.exports = { runCurrentLine, runSelectedCode };
