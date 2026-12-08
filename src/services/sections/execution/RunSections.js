'use strict';

const path = require('node:path');

class RunSectionsController {
  constructor (vscode, sectionProvider, adapter, debugRunner, terminalService) {
    this.vscode = vscode;
    this.sectionProvider = sectionProvider;
    this.adapter = adapter;
    this.debugRunner = debugRunner;
    this.terminalService = terminalService;
    this.running = false;
  }

  debugEnabled () {
    return !!this.debugRunner && this.vscode.workspace.getConfiguration('matlabConciseOpen').get('sections.debugging', true);
  }

  canUseTemporaryScript (editor) {
    const mode = this.vscode.workspace.getConfiguration('matlabConciseOpen').get('selection.executionMode', 'temporaryScript');
    return mode !== 'commandWindow' &&
      editor?.document.languageId === 'matlab' &&
      editor.document.uri?.scheme === 'file' && /\.m$/iu.test(editor.document.fileName) &&
      editor.selections.length === 1 &&
      this.vscode.debug?.activeDebugSession?.type !== 'matlab';
  }

  selectionUsesTemporaryScript (editor) {
    return this.canUseTemporaryScript(editor) && !editor.selection.isEmpty;
  }

  async execute (direction = 'below') {
    const editor = this.vscode.window.activeTextEditor;
    if (editor?.document.languageId !== 'matlab') return;
    const { document } = editor;

    const sectionResult = this.sectionProvider.getSectionForEditor(editor);
    if (sectionResult.status === 'loading' || sectionResult.status === 'notReady') {
      void this.vscode.window.showInformationMessage(
        'The official MATLAB section data is not ready yet. Wait for MATLAB analysis to finish.'
      );
      return;
    }
    if (sectionResult.status !== 'ready') return;

    const section = sectionResult.section.range;
    let start = section.start.line;
    let end = document.lineCount - 1;
    if (direction === 'above') {
      start = 0;
      end = section.start.line - 1;
    } else if (direction === 'advance' || direction === 'current') {
      end = section.end.line;
    }
    if (end < start) {
      void this.vscode.window.showInformationMessage('There are no MATLAB sections above the current section.');
      return;
    }

    // MathWorks sorts section ranges by their starting line.
    const nextLine = direction === 'advance' ? sectionResult.sectionRanges.find(({ range }) =>
      range.start.line > end)?.range.start.line : undefined;

    return this.runRange(editor, start, end, sectionResult.sectionRanges, nextLine);
  }

  async executeSelection () {
    const editor = this.vscode.window.activeTextEditor;
    if (editor?.document.languageId !== 'matlab' || editor.selections.length !== 1 || editor.selection.isEmpty) return;
    const { start, end } = editor.selection;
    const last = end.character === 0 ? end.line - 1 : end.line;
    const range = { start, end: { line: last } };
    return this.runRange(editor, start.line, last, [{ range }], undefined, editor.selection);
  }

  async executeLine () {
    const editor = this.vscode.window.activeTextEditor;
    if (!this.canUseTemporaryScript(editor) || !editor.selection.isEmpty) return;
    const line = editor.selection.active.line;
    const text = editor.document.lineAt(line).text;
    if (!text.trim() || text.trimStart().startsWith('%')) return;
    const selected = new this.vscode.Selection(line, 0, line, text.length);
    return this.runRange(editor, line, line, [{ range: { start: selected.start, end: { line } } }], undefined, selected);
  }

  async runRange (editor, start, end, sectionRanges, nextLine, selected) {
    if (this.running) {
      void this.vscode.window.showInformationMessage('A MATLAB section is already running.');
      return;
    }
    const { document, selection } = editor;
    const version = document.version;
    this.running = true;
    try {
      const filename = path.basename(document.fileName);
      const snapshot = document.getText();
      let source = snapshot;
      if (selected) {
        // Blank the unselected characters on the boundary lines while preserving source locations.
        const first = document.offsetAt(selected.start);
        const lineStart = first - selected.start.character;
        const after = document.offsetAt(selected.end);
        const lineEnd = selected.end.character === 0 ? after
          : after + document.lineAt(end).text.length - selected.end.character;
        source = snapshot.slice(0, lineStart) + ' '.repeat(first - lineStart) +
          snapshot.slice(first, after) + ' '.repeat(lineEnd - after) + snapshot.slice(lineEnd);
      }
      await this.terminalService.openTerminalOrBringToFront();
      const mvm = await this.adapter.getReadyMvm();
      if (mvm.isBusy?.()) throw new Error('Wait for MATLAB to become idle before running sections.');
      if (mvm.isDebugging()) throw new Error('Stop debugging before running MATLAB sections.');
      if (typeof mvm.getMatlabRelease !== 'function') {
        throw new Error('The MathWorks extension does not expose the MATLAB release.');
      }

      // Match the official Run Section protocol, including its older character-range form.
      const release = mvm.getMatlabRelease();
      const legacy = release == null || /^R(?:202[01][ab]|2022[ab]|2023a)$/u.test(release);
      let position = start + 1;
      let extent = end + 1;
      if (legacy) {
        const lines = source.split(/\r\n|\r|\n/u);
        position = lines.slice(0, start).join('\n').length + 1;
        extent = lines.slice(start, end + 1).join('\n').length + 1;
      }
      const debugEnabled = this.debugEnabled();
      const editorId = debugEnabled ? 'mct' : 'vscode';
      const args = [filename, filename, source, position, extent, -1, editorId, '', false, false];
      if (!legacy) {
        args.push(sectionRanges.map(({ range }) => [
          range.start.line + 1, range.end.line + 1
        ]));
      }
      if (selected && this.debugRunner) {
        await this.debugRunner.run(document, args, mvm, { start, end }, snapshot);
      } else if (debugEnabled) {
        const mode = this.vscode.workspace.getConfiguration('matlabConciseOpen').get('sections.executionMode', 'blankCopy');
        await this.debugRunner.run(document, args, mvm, mode === 'blankCopy' ? { start, end } : undefined, snapshot);
      } else {
        await this.adapter.callMatlab(() =>
          mvm.feval('matlab.internal.editor.evaluateCode', 0, args, true, ['Debugging']));
      }

      if (nextLine !== undefined && nextLine < document.lineCount && document.version === version &&
          this.vscode.window.activeTextEditor === editor && editor.selection.isEqual(selection) && !mvm.isDebugging()) {
        const target = new this.vscode.Range(nextLine, 0, nextLine, 0);
        const nextEditor = await this.vscode.window.showTextDocument(document, {
          viewColumn: editor.viewColumn,
          selection: target
        });
        nextEditor.revealRange(target);
      }
    } catch (error) {
      void this.vscode.window.showErrorMessage(error.message);
    } finally {
      this.running = false;
    }
  }
}

module.exports = { RunSectionsController };
