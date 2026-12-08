'use strict';

const path = require('node:path');
const { createSymbolApi } = require('./SymbolApi');
const { SymbolBridge } = require('./SymbolBridge');

function registerSymbolApi (vscode, context, resolver) {
  const api = createSymbolApi(vscode, resolver);
  const bridge = new SymbolBridge(api.resolveSymbol);
  const start = async () => {
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before enabling the symbol bridge.');
    return bridge.start();
  };
  context.subscriptions.push(bridge,
    vscode.commands.registerCommand('matlabConciseOpen.resolveSymbol', api.resolveSymbol),
    vscode.commands.registerCommand('matlabConciseOpen.startSymbolBridge', start),
    vscode.commands.registerCommand('matlabConciseOpen.stopSymbolBridge', () => bridge.stop()),
    vscode.commands.registerCommand('matlabConciseOpen.copySymbolMcpConfiguration', async () => {
      try {
        const connection = await start();
        const config = { mcpServers: { 'matlab-symbols': {
          command: 'node', args: [path.join(__dirname, 'SymbolMcp.js')], env: {
            MATLAB_SYMBOL_ENDPOINT: connection.endpoint,
            MATLAB_SYMBOL_TOKEN: connection.token
          }
        } } };
        await vscode.env.clipboard.writeText(JSON.stringify(config, null, 2));
        void vscode.window.showInformationMessage('MATLAB Symbol MCP configuration copied. Node.js 18+ is required. Copy again after reloading this window.');
        return config;
      } catch (error) {
        void vscode.window.showErrorMessage(error.message);
        return undefined;
      }
    })
  );
  return api;
}

module.exports = { registerSymbolApi };
