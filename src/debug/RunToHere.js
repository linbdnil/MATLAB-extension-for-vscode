'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { matlabStringLiteral } = require('../services/matlab/MatlabSession');
const { ensureMatlabDebugSession } = require('./MatlabDebugSession');

const CONTAINERS = new Set(['IF', 'FOR', 'PARFOR', 'WHILE', 'SWITCH', 'TRY', 'SPMD']);
const HEADERS = ['IFHEAD', 'ELSEIF', 'FOR', 'PARFOR', 'WHILE', 'SWITCH', 'CASE'];

function rows (value) {
  return typeof value[0] === 'string' ? [value] : value;
}

function resolveTarget (tree, line, text) {
  const [rawNodes, headers] = tree;
  const nodes = rows(rawNodes);
  const first = nodes.find(([kind]) => kind !== 'COMMENT' && kind !== 'BLKCOM');
  if (nodes.some(([kind]) => kind === 'ERR')) {
    throw new Error('MATLAB could not parse this file.');
  }
  if (['FUNCTION', 'CLASSDEF'].includes(first?.[0])) {
    throw new Error('Run to Here requires a MATLAB script.');
  }

  const functions = nodes.filter(([kind]) => kind === 'FUNCTION');
  const inFunction = location => functions.some(([, start, end]) => +start <= location && location <= +end);
  if (inFunction(line)) throw new Error('Run to Here requires a line in the script body.');

  const isBlankOrComment = /^\s*(?:%|$)/u.test(text) ||
    nodes.some(([kind, start, end]) => kind === 'BLKCOM' && +start <= line && line <= +end);
  if (isBlankOrComment) {
    return { line, accepts: actual => actual > line && !inFunction(actual) };
  }

  const statements = nodes.filter(([kind, , , statement]) => statement === 'true' && !CONTAINERS.has(kind));
  const candidates = [...statements, ...headers].filter(([, start, end]) => +start <= line && line <= +end);
  const start = candidates.reduce((latest, [, firstLine]) => Math.max(latest, +firstLine), 0) || line;
  return { line: start, accepts: actual => actual === start };
}

function breakpointList (encoded) {
  const data = JSON.parse(encoded);
  return [data].flat().flatMap(record => {
    const lines = [record.line].flat();
    const indices = [record.anonymous].flat();
    const conditions = [record.expression].flat();
    return lines.map((line, i) => ({
      line,
      anonymous: indices[i] || 0,
      condition: conditions[i] || ''
    }));
  });
}

const FILE_NOT_ON_PATH = 0;
const FILE_WILL_RUN = 1;
const FILE_SHADOWED_BY_CURRENT_FOLDER = 2;
const FILE_SHADOWED_BY_TOOLBOX = 3;

function scriptCommand (file) {
  const { name, dir } = path.parse(file);
  const parts = [name];
  let folder = dir;
  if (path.basename(folder).startsWith('@')) {
    parts.unshift(path.basename(folder).slice(1));
    folder = path.dirname(folder);
  }
  while (path.basename(folder).startsWith('+')) {
    parts.unshift(path.basename(folder).slice(1));
    folder = path.dirname(folder);
  }
  if (!parts.every(part => /^[A-Za-z][A-Za-z0-9_]*$/u.test(part))) {
    throw new Error('MATLAB cannot resolve this script by name.');
  }
  return parts.join('.');
}

function breakpointLocation ({ line, anonymous }) {
  return anonymous > 0 ? line + '@' + anonymous : String(line);
}

class RunToHereController {
  constructor (vscode, adapter, mvm) {
    this.vscode = vscode;
    this.adapter = adapter;
    this.mvm = mvm;
    this.running = false;
  }

  async execute () {
    const editor = this.vscode.window.activeTextEditor;
    const document = editor?.document;
    if (document?.languageId !== 'matlab') return;
    if (document.uri.scheme !== 'file' || document.isDirty || !/\.m$/iu.test(document.fileName)) {
      void this.vscode.window.showInformationMessage('Save the MATLAB script before using Run to Here.');
      return;
    }
    if (this.running) {
      void this.vscode.window.showInformationMessage('Run to Here is already active.');
      return;
    }

    const version = document.version;
    const line = editor.selection.active.line;
    const text = document.lineAt(line).text;
    const file = document.fileName;
    const checkDocument = () => {
      if (document.isDirty || document.isClosed || document.version !== version) {
        throw new Error('The MATLAB script changed. Save it and retry Run to Here.');
      }
    };
    this.running = true;
    try {
      const mvm = this.mvm;
      if (mvm.getMatlabState?.() !== 'connected') {
        throw new Error('Connect MATLAB before using Run to Here.');
      }
      if (mvm.isDebugging() || mvm.isBusy?.()) {
        throw new Error('Run to Here requires MATLAB to be idle.');
      }
      if (typeof mvm.on !== 'function' || typeof mvm.eval !== 'function') {
        throw new Error('The MathWorks extension does not expose the required debugging interface.');
      }
      await this.run(mvm, file, line + 1, text, checkDocument);
    } catch (error) {
      void this.vscode.window.showErrorMessage(error.message);
    } finally {
      this.running = false;
    }
  }

  async run (mvm, file, line, text, checkDocument) {
    const literal = matlabStringLiteral(file);
    const call = (name, outputs, args) => this.adapter.callMatlab(() => mvm.feval(name, outputs, args, false));
    const evaluate = async expression => (await call('evalin', 1, ['base', expression]))?.result?.[0];
    const command = scriptCommand(file);
    // Match MathWorks Run File's path check and launch by name from the current folder.
    const fileStatus = async () => (await call('mdbfileonpath', 2, [file]))?.result?.[1];

    // Query MATLAB's parse tree instead of trying to parse continuation lines in JavaScript.
    const pack = '@(n) [string(kinds(n)),string(pos2lc(n,lefttreepos(n))),string(pos2lc(n,righttreepos(n))),string(reshape(isstmt(n),[],1))]';
    const headerKinds = '{' + HEADERS.map(matlabStringLiteral).join(',') + '}';
    const header = '@(n) [string(kinds(n)),string(pos2lc(n,lefttreepos(n))),' +
      'string(max([pos2lc(n,lefttreepos(n));pos2lc(n.Left,righttreepos(n.Left));' +
      'pos2lc(n.Body,lefttreepos(n.Body))-1]))]';
    const treeQuery = `feval(@(t,p,h) jsonencode({p(t),arrayfun(@(i) h(select(t,i)),` +
      `indices(mtfind(t,'Kind',${headerKinds})),'UniformOutput',false)}),` +
      `mtree(${literal},'-file','-comments'),${pack},${header})`;
    const target = resolveTarget(JSON.parse(await evaluate(treeQuery)), line, text);
    checkDocument();

    if (!await this.prepareScriptPath(await fileStatus(), call, fileStatus, file, checkDocument)) return;

    const status = `feval(@(b) jsonencode(b(strcmpi({b.file},${literal}))),dbstatus('-completenames'))`;
    const getBreakpoints = async () => breakpointList(await evaluate(status));
    const conditionId = 'matlabConcise_' + randomUUID();
    const condition = `builtin('strcmp','${conditionId}','${conditionId}')`;
    const previous = await getBreakpoints();
    const existing = previous.find(item => item.line === target.line && !item.anonymous);
    const clear = item => call('dbclear', 0, ['in', file, 'at', breakpointLocation(item)]);
    const set = item => call('dbstop', 0, [
      'in', file, 'at', breakpointLocation(item),
      ...(item.condition ? ['if', item.condition] : [])
    ]);

    let placedLine;
    let cleanupPending;
    let subscription;
    let temporaryRequested = false;
    const cleanup = () => {
      if (!temporaryRequested) return Promise.resolve();
      cleanupPending ??= (async () => {
        const current = await getBreakpoints();
        const owned = current.filter(item => item.condition.includes(conditionId));
        for (const item of owned) await clear(item);
        temporaryRequested = false;
      })().finally(() => { cleanupPending = undefined; });
      return cleanupPending;
    };

    try {
      if (existing) {
        if (!target.accepts(existing.line) || existing.condition) {
          throw new Error('Choose a target without a conditional or relocated breakpoint.');
        }
      } else {
        temporaryRequested = true;
        await set({ line: target.line, condition });
        const current = await getBreakpoints();
        const actual = current.find(item => item.condition.includes(conditionId));
        if (!actual) throw new Error('MATLAB could not place a breakpoint at this location.');
        placedLine = actual.line;
        const replaced = previous.find(item => item.line === actual.line && item.anonymous === actual.anonymous);
        if (replaced) {
          // MATLAB may relocate a breakpoint from a comment onto a user's breakpoint.
          await set(replaced);
          if (replaced.condition) throw new Error('The target already has a conditional breakpoint.');
        }
        if (!target.accepts(actual.line) || actual.anonymous) {
          throw new Error('MATLAB could not stop at the requested statement. Choose an executable line.');
        }
      }

      checkDocument();
      if (mvm.isDebugging() || mvm.isBusy?.()) {
        throw new Error('MATLAB started another operation. Retry Run to Here when it is idle.');
      }
      if (placedLine !== undefined) {
        // MATLAB can pause at a user's breakpoint before reaching ours.
        subscription = mvm.on('promptChange', async prompt => {
          if (prompt !== 'DEBUG' || !temporaryRequested) return;
          try {
            const result = await call('eval', 1, ["jsonencode(dbstack('-completenames'))"]);
            const [frame] = [JSON.parse(result.result[0])].flat();
            if (frame?.line === placedLine && typeof frame.file === 'string' &&
                path.relative(file, frame.file) === '') await cleanup();
          } catch {
            // The prompt may already have resumed. Execution completion also cleans up.
          }
        });
      }
      if (await fileStatus() !== FILE_WILL_RUN) {
        throw new Error('MATLAB no longer resolves this script. Check its folder and search path.');
      }
      await ensureMatlabDebugSession(this.vscode);
      checkDocument();
      if (mvm.isDebugging() || mvm.isBusy?.()) {
        throw new Error('Run to Here requires MATLAB to be idle.');
      }
      await this.adapter.callMatlab(() => mvm.eval(command, true));
    } finally {
      subscription?.dispose();
      if (temporaryRequested && mvm.getMatlabState() === 'connected') await cleanup();
    }
  }

  async prepareScriptPath (status, call, fileStatus, file, checkDocument) {
    if (status === FILE_WILL_RUN) return true;

    const cwdShadow = status === FILE_SHADOWED_BY_CURRENT_FOLDER;
    if (!cwdShadow && status !== FILE_NOT_ON_PATH && status !== FILE_SHADOWED_BY_TOOLBOX) {
      throw new Error('MATLAB cannot run this exact script. Check its name and whether another file shadows it.');
    }

    const choice = cwdShadow
      ? await this.vscode.window.showWarningMessage(
        'File is shadowed by another file in the current folder.', 'Change Folder', 'Cancel')
      : await this.vscode.window.showWarningMessage(
        'File is not found in the current folder or on the MATLAB path.', 'Add to Path', 'Change Folder', 'Cancel');
    if (choice !== 'Add to Path' && choice !== 'Change Folder') return false;
    checkDocument();
    await call(choice === 'Add to Path' ? 'addpath' : 'cd', 0, [path.dirname(file)]);
    if (await fileStatus() !== FILE_WILL_RUN) {
      throw new Error('MATLAB still cannot resolve this exact script after updating its folder or path.');
    }
    return true;
  }
}

module.exports = { RunToHereController, resolveTarget };
