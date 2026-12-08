'use strict';

// Read a name from editor text only; semantic resolution belongs to SymbolResolver.
const IDENTIFIER = /\b[A-Za-z][A-Za-z0-9_]*\b/gu;
const DOTTED_NAME = /\b[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*\b/gu;
const COMPLETE_SELECTION = /^([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*)(?:[ \t]*\([^\r\n]*\))?$/u;

function getNameAtPosition (line, character) {
  for (const match of line.matchAll(DOTTED_NAME)) {
    const nameStart = match.index;
    if (character < nameStart) break;
    if (character > nameStart + match[0].length) continue;

    for (const component of match[0].matchAll(IDENTIFIER)) {
      const componentEnd = component.index + component[0].length;
      if (character <= nameStart + componentEnd) {
        return match[0].slice(0, componentEnd);
      }
    }
  }
  return undefined;
}

function getOpenTarget (editor) {
  if (editor === undefined ||
      editor.document.languageId !== 'matlab' ||
      editor.selections.length !== 1) {
    return undefined;
  }

  const { document, selection } = editor;
  if (selection.isEmpty) {
    const { line, character } = selection.active;
    return getNameAtPosition(document.lineAt(line).text, character);
  }

  const text = document.getText(selection);
  const selectedName = COMPLETE_SELECTION.exec(text.trim())?.[1];
  if (selectedName === undefined || selectedName.includes('.')) return selectedName;

  const nameOffset = document.offsetAt(selection.start) + text.indexOf(selectedName);
  const { line, character } = document.positionAt(nameOffset);
  return getNameAtPosition(document.lineAt(line).text, character + selectedName.length)
    ?? selectedName;
}

module.exports = { getNameAtPosition, getOpenTarget };
