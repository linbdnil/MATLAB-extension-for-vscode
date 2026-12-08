'use strict';

const { matlabDisplayText } = require('../utils/MatlabDisplayText');
const { formatHelpSummary } = require('../services/help/HelpSummary');
const { getNameAtPosition } = require('../services/symbols/EditorTarget');
const { OPEN_HOVER_VARIABLE_COMMAND } = require('./OpenVariable');
const { WORKSPACE_MATRIX_LIMIT, WORKSPACE_MATRIX_EDGE } = require('../services/matlab/MatlabSession');

const OPEN_CLASS_HELP = 'matlabConciseOpen.openHoverClassHelp';
const CLASS_NAME = /^[a-z][\w]*(?:\.[a-z][\w]*)*$/iu;
const HELP_ANCHOR = /<a[ \t]+href="matlab:helpPopup\('([a-z][\w.]*)'\)"[^<>\r\n]*>([a-z][\w.]*)<\/a>/giu;

function readMatrixAxis (settings, axis) {
  function readInteger (key, minimum, fallback) {
    const value = settings.get('workspaceHover.matrix' + key, fallback);
    return Number.isInteger(value) && value >= minimum && value <= 30 ? value : fallback;
  }
  const threshold = readInteger(axis + 'Threshold', 2, WORKSPACE_MATRIX_LIMIT);
  const leading = Math.min(readInteger('Leading' + axis + 's', 1, WORKSPACE_MATRIX_EDGE), threshold - 1);
  const trailing = Math.min(readInteger('Trailing' + axis + 's', 1, WORKSPACE_MATRIX_EDGE), threshold - leading);
  return { threshold, leading, trailing };
}

function formatMatrixPreview (name, matrix, { rows: rowAxis, columns: columnAxis, compact }) {
  const [rows, columns] = matrix.size;
  const omitRows = rows > rowAxis.threshold;
  const omitColumns = columns > columnAxis.threshold;
  const shownRows = omitRows ? rowAxis.leading + rowAxis.trailing : rows;
  const shownColumns = omitColumns ? columnAxis.leading + columnAxis.trailing : columns;
  const separator = compact ? ' ' : '  ';
  const cells = Array.from({ length: shownColumns }, (_, column) =>
    matrix.values.slice(column * shownRows, (column + 1) * shownRows));
  const widths = cells.map(column => Math.max(...column.map(value => value.length)));

  const lines = [];
  for (let row = 0; row < shownRows; row++) {
    if (omitRows && row === rowAxis.leading) {
      const gap = widths.map(width => '⋮'.padStart(width));
      if (omitColumns) gap.splice(columnAxis.leading, 0, '⋱');
      lines.push(gap.join(separator));
    }
    const values = cells.map((column, index) => column[row].padStart(widths[index]));
    if (omitColumns) values.splice(columnAxis.leading, 0, '…');
    lines.push(values.join(separator));
  }
  return `${name}: ${rows}×${columns} ${matrix.class} =\n\n${lines.join('\n')}`;
}

function createHelpLink (vscode, name, kind) {
  const args = encodeURIComponent(JSON.stringify([name]));
  const label = kind === 'class' ? 'Open Class Help' : 'Open Function Help';
  const help = new vscode.MarkdownString('[' + label + '](command:' + OPEN_CLASS_HELP + '?' + args + ')');
  help.isTrusted = { enabledCommands: [OPEN_CLASS_HELP] };
  return help;
}

function registerWorkspaceHover (vscode, adapter, readSummary, resolver) {
  return vscode.languages.registerHoverProvider('matlab', {
    async provideHover (document, position, token) {
      const line = document.lineAt(position.line).text;
      if (line.trimStart().startsWith('%')) return undefined;
      const name = getNameAtPosition(line, position.character);
      if (!name) return undefined;

      try {
        const settings = vscode.workspace.getConfiguration('matlabConciseOpen', document.uri);
        const showHelp = settings.get('help.showInHover', true);
        const options = {
          compact: settings.get('workspaceHover.style', 'compact') !== 'roomy',
          rows: readMatrixAxis(settings, 'Row'),
          columns: readMatrixAxis(settings, 'Column')
        };
        const request = resolver.capture(document, position, name);
        let target = await resolver.resolve(request, token);
        // An official definition that is not a declaration has no help topic. Built-in
        // classes such as table still need Open Class Help; Ctrl+D keeps that definition.
        if (target.kind === 'unresolved' || (target.kind === 'local' && target.source === 'official-definition')) {
          const builtin = await adapter.lookupBuiltinTopic?.(name, token);
          if (builtin?.topic) target = builtin;
        }
        if (target.kind === 'unresolved' || target.kind === 'local') return undefined;
        const preview = target.kind === 'variable' && target.workspace === 'base'
          ? await adapter.getWorkspaceDataTip(name, token, options) : undefined;
        if (resolver.stale(request, token)) return undefined;
        if (token.isCancellationRequested) return undefined;
        if (!preview) {
          if (!showHelp) return undefined;
          if (!target.topic || token.isCancellationRequested) return undefined;
          const summary = await readSummary?.(target, token);
          if (resolver.stale(request, token)) return undefined;
          if (token.isCancellationRequested) return undefined;
          if (target.method && !summary) return undefined;
          const link = createHelpLink(vscode, target, target.kind);
          return new vscode.Hover(summary ? [formatHelpSummary(vscode, summary), link] : [link]);
        }

        const text = typeof preview === 'string'
          ? matlabDisplayText(preview)
          : formatMatrixPreview(name, preview, options);
        const contents = new vscode.MarkdownString();
        contents.appendText('MATLAB base workspace');
        contents.appendCodeblock(text.length > 4000 ? text.slice(0, 4000) + '\n…' : text, 'text');
        const args = encodeURIComponent(JSON.stringify([name]));
        const action = new vscode.MarkdownString(
          `[Open Variable in MATLAB](command:${OPEN_HOVER_VARIABLE_COMMAND}?${args})`
        );
        action.isTrusted = { enabledCommands: [OPEN_HOVER_VARIABLE_COMMAND] };
        const blocks = [contents, action];
        const link = showHelp && typeof preview === 'string' && [...preview.matchAll(HELP_ANCHOR)]
          .find(([, target, label]) => target === label && CLASS_NAME.test(target));
        if (link) blocks.push(createHelpLink(vscode, link[1], 'class'));
        return new vscode.Hover(blocks);
      } catch {
        // Normal editing still works if the session is unavailable or the name cannot be read.
        return undefined;
      }
    }
  });
}

module.exports = { registerWorkspaceHover, OPEN_CLASS_HELP, CLASS_NAME };
