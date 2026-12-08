'use strict';

const vscode = require('vscode');
const { MatlabSession } = require('./matlab/MatlabSession');
const { RunSectionsController } = require('./sections/execution/RunSections');
const { SectionDebugRunner } = require('./sections/execution/SectionDebug');
const { SectionBarController } = require('./sections/view/SectionBarController');
const { SectionQuery } = require('./sections/model/SectionQuery');
const { RunToHereController } = require('../debug/RunToHere');
const { registerDebugHoverCleanup } = require('../debug/DebugHover');
const { runCurrentLine, runSelectedCode } = require('../commandwindow/RunSelectedCode');
const { loadMatFile } = require('../workspacebrowser/LoadMatFile');
const { OPEN_HOVER_VARIABLE_COMMAND, OpenVariableController } = require('../workspacebrowser/OpenVariable');
const { registerWorkspaceHover, OPEN_CLASS_HELP, CLASS_NAME } = require('../workspacebrowser/WorkspaceHover');
const { createDiagnostics } = require('./symbols/Diagnostics');
const { SymbolResolver } = require('./symbols/SymbolResolver');
const { registerSymbolApi } = require('./symbols/api/SymbolApiRegistration');
const { getOpenTarget } = require('./symbols/EditorTarget');
const { openEditorSelection } = require('./symbols/OpenSelection');
const { createCompletionDecorator } = require('./help/CompletionHelp');
const { createHelpSummaryReader } = require('./help/HelpSummary');
const { registerMatlabHelp } = require('./help/MatlabHelp');

function registerConciseFeatures ({ client, mvm, terminalService, sectionModel, execution }) {
  const subscriptions = [];
  const register = (command, handler) => subscriptions.push(vscode.commands.registerCommand(command, handler));
  const matlab = new MatlabSession(vscode, { client, mvm });
  const diagnostics = createDiagnostics(vscode);
  const resolver = new SymbolResolver(vscode, matlab, diagnostics.trace);
  const readSummary = createHelpSummaryReader(matlab);
  const showHelp = registerMatlabHelp(vscode, matlab, subscriptions);
  const symbolApi = registerSymbolApi(vscode, { subscriptions }, resolver);
  client.decorateCompletion = createCompletionDecorator(vscode, readSummary, resolver, diagnostics);

  const sectionQuery = new SectionQuery(sectionModel);
  const sectionDebug = new SectionDebugRunner(vscode, matlab);
  const sections = new RunSectionsController(vscode, sectionQuery, matlab, sectionDebug, terminalService);
  const runToHere = new RunToHereController(vscode, matlab, mvm);
  const variables = new OpenVariableController(vscode, matlab, resolver);

  subscriptions.push(diagnostics, resolver, sectionDebug, new SectionBarController(vscode, sectionQuery),
    registerDebugHoverCleanup(vscode), registerWorkspaceHover(vscode, matlab, readSummary, resolver));

  const runSection = (advance = false) => sections.debugEnabled()
    ? sections.execute(advance ? 'advance' : 'current')
    : execution.handleRunSection(sectionModel, advance);
  const runSelection = () => sections.selectionUsesTemporaryScript(vscode.window.activeTextEditor)
    ? sections.executeSelection()
    : execution.handleRunSelection();

  async function openHelp (target) {
    const name = typeof target === 'string' ? target : target?.topic;
    if (typeof name !== 'string' || !CLASS_NAME.test(name)) return;
    try {
      await showHelp(target);
    } catch (error) {
      void vscode.window.showErrorMessage(error.message);
    }
  }

  register(OPEN_CLASS_HELP, openHelp);
  register('matlabConciseOpen.openEditorHelp', async () => {
    const editor = vscode.window.activeTextEditor;
    const name = getOpenTarget(editor);
    if (!name) {
      void vscode.window.showInformationMessage('Place the cursor on a MATLAB function or class name.');
      return;
    }
    const target = await resolver.resolve(resolver.capture(editor.document, editor.selection.active, name, { preview: false }));
    if (target.topic) return openHelp(target);
    void vscode.window.showInformationMessage('No help target could be resolved in this context.');
  });

  register('matlabConciseOpen.runSectionsAbove', () => sections.execute('above'));
  register('matlabConciseOpen.runSectionAndBelow', () => sections.execute('below'));
  register('matlabConciseOpen.runSectionAndAdvance', () => runSection(true));
  register('matlabConciseOpen.runToHere', () => runToHere.execute());
  register('matlabConciseOpen.runCurrentLine', () => runCurrentLine(vscode, matlab, sections, terminalService));
  register('matlabConciseOpen.runSelectedCode', () => runSelectedCode(vscode));
  register('matlabConciseOpen.openSelection', () => openEditorSelection(vscode, matlab, resolver));
  register('matlabConciseOpen.openVariable', () => variables.executeSelection());
  register('matlabConciseOpen.openWorkspaceVariable', context => variables.executeWorkspace(context?.varName));
  register(OPEN_HOVER_VARIABLE_COMMAND, name => variables.executeHover(name));
  register('matlabConciseOpen.loadMatFile', uri => loadMatFile(vscode, matlab, uri));

  return {
    symbolApi,
    runSection,
    runSelection,
    openWorkspaceVariable: name => variables.executeWorkspace(name),
    dispose () {
      client.decorateCompletion = undefined;
      for (const subscription of subscriptions.reverse()) subscription.dispose();
    }
  };
}

module.exports = { registerConciseFeatures };
