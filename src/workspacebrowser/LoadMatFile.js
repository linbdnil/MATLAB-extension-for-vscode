'use strict';

async function loadMatFile (vscode, adapter, uri) {
  let loaded;
  try {
    if (uri?.scheme !== 'file' || !/\.mat$/iu.test(uri.fsPath)) {
      throw new Error('Select a local MAT-file in Explorer.');
    }
    const config = vscode.workspace.getConfiguration('matlabConciseOpen.matFiles', uri);
    const openAfterLoad = config.get('afterLoad', 'none') === 'open';
    const variables = await adapter.inspectMatFile(uri.fsPath);
    if (!variables.length) {
      void vscode.window.showInformationMessage('This MAT-file contains no variables.');
      return;
    }
    let selected = variables;
    if (variables.length > 1 && config.get('loadMode', 'select') !== 'all') {
      const items = variables.map(variable => ({
        label: variable.name,
        description: `${variable.size.join(' × ')} ${variable.class}`,
        detail: `${variable.bytes} bytes`,
        picked: true,
        variable
      }));
      const picked = await vscode.window.showQuickPick(items, {
        canPickMany: true, title: 'MATLAB: Load MAT-File',
        placeHolder: 'Select variables to load into the base workspace',
        matchOnDescription: true
      });
      if (!picked?.length) return;
      selected = picked.map(item => item.variable);
    }
    const existing = new Set(await adapter.getBaseVariableNames());
    const policy = config.get('conflictPolicy', 'overwrite');
    const reserved = new Set([...existing, ...selected.map(v => v.name)]);
    const mappings = [];
    for (const variable of selected) {
      const source = variable.name;
      let target = source;
      if (existing.has(source)) {
        if (policy === 'skip') continue;
        if (policy === 'rename') {
          let index = 1;
          do {
            const suffix = '_' + index++;
            target = source.slice(0, 63 - suffix.length) + suffix;
          } while (reserved.has(target));
        }
      }
      reserved.add(target);
      mappings.push({ source, target });
    }
    if (!mappings.length) return;
    await adapter.loadMatVariables(uri.fsPath, mappings, policy === 'overwrite');
    loaded = mappings.map(mapping => mapping.target);
    if (openAfterLoad) {
      for (const name of loaded) await adapter.openVariable(name, { baseWorkspace: true });
    }
  } catch (error) {
    void vscode.window.showErrorMessage(loaded
      ? `Loaded ${loaded.join(', ')}; opening variables failed: ${error.message}`
      : `Could not load MAT-file: ${error.message}`);
  }
}

module.exports = { loadMatFile };
