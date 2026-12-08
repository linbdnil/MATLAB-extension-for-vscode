'use strict';

const OPEN_HOVER_VARIABLE_COMMAND = 'matlabConciseOpen.openHoverVariable';
const MATLAB_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]{0,62}$/u;

function getSelectedVariableName (editor) {
  if (editor === undefined ||
      editor.document.languageId !== 'matlab' ||
      editor.selections.length !== 1 ||
      editor.selection.isEmpty) {
    return undefined;
  }

  const selectedText = editor.document.getText(editor.selection).trim();
  return MATLAB_IDENTIFIER.test(selectedText) ? selectedText : undefined;
}

class OpenVariableController {
  constructor (vscodeApi, adapter, resolver) {
    this.vscode = vscodeApi;
    this.adapter = adapter;
    this.resolver = resolver;
  }

  async executeSelection () {
    const variableName = getSelectedVariableName(this.vscode.window.activeTextEditor);
    if (variableName === undefined) {
      void this.vscode.window.showErrorMessage(
        'Select one simple MATLAB variable name before opening it.'
      );
      return;
    }

    const editor = this.vscode.window.activeTextEditor;
    const target = await this.resolver.resolve(this.resolver.capture(
      editor.document, editor.selection.active, variableName, { preview: false }));
    if (target.kind !== 'variable') {
      void this.vscode.window.showInformationMessage('No variable is available in the current MATLAB scope.');
      return;
    }
    await this.openVariable(variableName, { baseWorkspace: target.workspace === 'base',
      frameFile: target.frameFile, functionName: target.functionName });
  }

  async executeWorkspace (variableName) {
    if (typeof variableName !== 'string' || !MATLAB_IDENTIFIER.test(variableName)) {
      void this.vscode.window.showErrorMessage(
        'The selected Workspace row does not contain a valid MATLAB variable name.'
      );
      return;
    }

    await this.openVariable(variableName);
  }

  async executeHover (variableName) {
    if (typeof variableName !== 'string' ||
        !variableName.split('.').every(part => MATLAB_IDENTIFIER.test(part))) return;

    await this.openVariable(variableName, { baseWorkspace: true });
  }

  async openVariable (variableName, options) {
    try {
      await this.adapter.openVariable(variableName, options);
    } catch (error) {
      void this.vscode.window.showErrorMessage(
        error?.message ?? 'MATLAB could not open the selected variable.'
      );
    }
  }
}

module.exports = {
  OPEN_HOVER_VARIABLE_COMMAND,
  MATLAB_IDENTIFIER,
  OpenVariableController,
  getSelectedVariableName
};
