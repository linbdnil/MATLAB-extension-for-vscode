'use strict';

const { matlabDisplayText } = require('../../utils/MatlabDisplayText');
const { CLASS_NAME } = require('../../workspacebrowser/WorkspaceHover');
const BROWSER_SETTING = 'matlabConciseOpen.help.browser';
const BUILTIN_SCHEME = 'matlab-builtin';
const TOPIC_HELP_COMMAND = 'matlabConciseOpen.openHelpTopic';
const HELP_TOPIC = /^[a-z][\w]*(?:[./][a-z][\w]*)*$/iu;
const BROWSER_HELP_COMMAND = 'matlabConciseOpen.openFullHelp';

function registerMatlabHelp (vscode, adapter, subscriptions) {
  let revision = 0;
  const isCursor = vscode.env?.uriScheme === 'cursor' || vscode.env?.appName === 'Cursor';
  const cursorCommand = (name, ...args) => vscode.commands.executeCommand('cursor.browserView.' + name, ...args);
  const cursorCommands = ['newTab', 'getURL', 'navigate', 'closeTab'].map(name => 'cursor.browserView.' + name);
  let cursorTab;
  let cursorQueue = Promise.resolve();
  function queueCursor (operation) {
    const pending = cursorQueue.then(operation);
    cursorQueue = pending.catch(() => {});
    return pending;
  }

  const ownedTabs = new Set();
  const tabGroups = vscode.window?.tabGroups;
  const getBrowser = () => vscode.workspace.getConfiguration('matlabConciseOpen').get('help.browser', 'system');
  const getTabs = () => tabGroups?.all.flatMap(group => group.tabs) ?? [];
  async function closeBrowserTabs () {
    if (isCursor) {
      await queueCursor(async () => {
        if (!cursorTab) return;
        const result = await cursorCommand('closeTab', cursorTab);
        if (result?.success || !await cursorCommand('getURL', cursorTab)) cursorTab = undefined;
      });
    }
    const openTabs = getTabs();
    const tabs = [...ownedTabs].filter(tab => openTabs.includes(tab));
    for (const tab of ownedTabs) {
      if (!openTabs.includes(tab)) ownedTabs.delete(tab);
    }
    if (tabs.length && await tabGroups.close(tabs)) {
      for (const tab of tabs) ownedTabs.delete(tab);
    }
  }
  subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(async event => {
      if (event.affectsConfiguration(BROWSER_SETTING) && getBrowser() !== 'integrated') {
        ++revision;
        try { await closeBrowserTabs(); } catch (error) {
          void vscode.window.showWarningMessage(error.message);
        }
      }
    }),
    vscode.workspace.registerTextDocumentContentProvider(BUILTIN_SCHEME, {
      async provideTextDocumentContent (uri) {
        const name = uri.path.slice(1).replace(/\.m$/u, '');
        if (!CLASS_NAME.test(name)) return '';
        let help;
        try { help = await adapter.getHelpText(name); } catch { help = undefined; }
        return ['% ' + name + ' is a compiled MATLAB built-in.',
          '% Implementation source is unavailable.', '%',
          ...(help ? matlabDisplayText(help).split(/\r?\n/u).map(line => '% ' + line) : [])].join('\n');
      }
    }),
    ...[BROWSER_HELP_COMMAND, TOPIC_HELP_COMMAND].map(command =>
      vscode.commands.registerCommand(command, async target => {
        const name = typeof target === 'string' ? target : target?.topic;
        if (typeof name !== 'string' || !HELP_TOPIC.test(name)) return;
        try { await showHelp(target); } catch (error) {
          void vscode.window.showErrorMessage(error.message);
        }
      }))
  );

  async function showHelp (target) {
    const name = typeof target === 'string' ? target : target.topic;
    const helpTopic = typeof target === 'object' && target.helpFile ? target.helpFile : name;
    const request = ++revision;
    const url = await adapter.getDocumentationUrl(helpTopic);
    if (request !== revision) return;
    if (getBrowser() !== 'integrated') {
      await closeBrowserTabs();
      if (request !== revision) return;
      if (!await vscode.env.openExternal(vscode.Uri.parse(url))) {
        throw new Error('Unable to open MATLAB documentation in the system browser.');
      }
      return;
    }
    {
      const command = 'workbench.action.browser.open';
      const commands = await vscode.commands.getCommands(true);
      if (request !== revision) return;
      if (isCursor && cursorCommands.every(candidate => commands.includes(candidate))) {
        try {
          const opened = await queueCursor(async () => {
            if (request !== revision) return false;
            if (cursorTab) {
              try {
                const current = await cursorCommand('getURL', cursorTab);
                if (current) {
                  await cursorCommand('navigate', url, cursorTab);
                  return true;
                }
              } catch {
                // The user closed the remembered tab.
              }
              cursorTab = undefined;
            }
            const result = await cursorCommand('newTab', url);
            if (!result?.success || typeof result.browserId !== 'string') return false;
            cursorTab = result.browserId;
            return true;
          });
          if (opened) return;
        } catch {
          // Report failure below; never substitute a short help summary.
        }
      } else if (commands.includes(command)) {
        try {
          const previousTabs = new Set(getTabs());
          const address = new URL(url);
          address.searchParams.set('matlabConciseHelp', '1');
          await vscode.commands.executeCommand(command, {
            url: address.toString(),
            reuseUrlFilter: '**/*matlabConciseHelp=1*'
          });
          const added = getTabs().filter(tab => !previousTabs.has(tab));
          const active = tabGroups?.activeTabGroup.activeTab;
          if (added.length === 1 && added[0] === active && active.input === undefined) ownedTabs.add(active);
          if (getBrowser() !== 'integrated') await closeBrowserTabs();
          return;
        } catch {
          // Report failure below when the integrated browser is unavailable.
        }
      }
    }
    if (request !== revision) return;
    throw new Error('Unable to open full MATLAB documentation in the integrated browser. ' +
      'Update VS Code or Cursor, or select "system" in matlabConciseOpen.help.browser.');
  }

  return showHelp;
}

module.exports = { registerMatlabHelp };
