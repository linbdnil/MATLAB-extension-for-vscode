'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { BlankSection } = require('./BlankSection');
const { matlabStringLiteral } = require('../../matlab/MatlabSession');
const { ensureMatlabDebugSession } = require('../../../debug/MatlabDebugSession');

const SECTION_HELPER_TIMEOUT_MS = 10000;
const sameFile = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  (process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));

function mapDebugMessage (message, state) {
  if (!state || state.sourceChanged) return;
  function source (item) {
    if (sameFile(item?.path, state.temp)) {
      item.path = state.original;
      item.name = path.basename(state.original);
      item.sourceReference = 0;
    }
  }
  const frames = message.body?.stackFrames ?? [];
  for (const frame of frames) {
    if (sameFile(frame.source?.path, state.temp)) {
      const tempName = path.basename(state.temp, '.m');
      if (typeof frame.name === 'string') frame.name = frame.name.replace(tempName, path.basename(state.original, '.m'));
    }
    source(frame.source);
  }
  for (const item of message.body?.sources ?? []) source(item);
  for (const item of message.body?.breakpoints ?? []) source(item.source);
  source(message.body?.source);
  source(message.body?.breakpoint?.source);
}

class SectionDebugRunner {
  constructor (vscode, adapter) {
    this.vscode = vscode;
    this.adapter = adapter;
    this.state = undefined;
    this.disposed = false;
    this.tracker = vscode.debug.registerDebugAdapterTrackerFactory('matlab', {
      createDebugAdapterTracker: () => ({ onDidSendMessage: message => mapDebugMessage(message, this.state) })
    });
  }

  async run (document, args, mvm, blankRange, snapshot = args[2]) {
    const source = args[2];
    if (this.disposed || this.state) throw new Error('A MATLAB section is already running or the extension is stopping.');
    if (document.uri?.scheme !== 'file' || !/\.m$/iu.test(document.fileName)) {
      throw new Error('Save this script as an .m file before running sections with breakpoints.');
    }
    const state = { original: document.fileName, mvm, closed: false, executing: false };
    this.state = state;
    const subscriptions = [];
    let session;
    let queue = Promise.resolve();
    const trace = mvm.hasSessionTracing ? this.adapter.client?.outputChannel : undefined;
    const step = async (label, action, isHelper = false) => {
      trace?.appendLine(`[Run Section] ${label} started`);
      let timer;
      try {
        const request = action();
        const result = isHelper ? await Promise.race([
          request,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${label}: MATLAB did not respond within ${SECTION_HELPER_TIMEOUT_MS / 1000} seconds.`)),
              SECTION_HELPER_TIMEOUT_MS);
          })
        ]) : await request;
        trace?.appendLine(`[Run Section] ${label} completed`);
        return result;
      } catch (error) {
        trace?.appendLine(`[Run Section] ${label} failed`);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    };
    const call = (name, count, args, user = false) => step(name, () =>
      this.adapter.callMatlab(() => mvm.feval(name, count, args, user)), !user);
    const blank = blankRange && new BlankSection();
    let connectionLost = false;
    const connectionListener = blank && mvm.on?.('stateChanged', (_old, current) => {
      if (current !== 'connected') connectionLost = true;
    });
    const canCleanBlank = () => !connectionLost && mvm.getMatlabState?.() === 'connected' &&
      !mvm.isDebugging() && !mvm.isBusy?.();
    const query = async (code, label = blank ? 'Parse local functions' : 'Resolve MATLAB helper script') => (await step(label, () =>
      this.adapter.callMatlab(() => mvm.feval('evalin', 1, ['base', code], false)), true))?.result?.[0];
    let currentDocument = document;
    const checkSource = () => {
      state.sourceChanged = !currentDocument || currentDocument.isClosed || currentDocument.getText() !== snapshot;
    };
    try {
      if (blank) {
        await blank.prepare(source, blankRange.start, blankRange.end, query, call);
        state.temp = blank.file;
      } else {
        state.temp = await query('matlab.internal.editor.eval.TmpFilePath.get(' + matlabStringLiteral(args[6]) + ').ScriptFile');
      }
      if (typeof state.temp !== 'string' || !path.isAbsolute(state.temp) || !/\.m$/iu.test(state.temp) ||
          sameFile(state.temp, state.original)) throw new Error('MATLAB did not return a valid section helper path.');
      this.adapter.sectionDebugSource = state;
      session = this.vscode.debug.activeDebugSession;
      if (session?.type !== 'matlab') session = undefined;
      const sync = async () => {
        checkSource();
        if (state.closed || state.sourceChanged) return;
        const breakpoints = this.vscode.debug.breakpoints.filter(bp =>
          bp.enabled && sameFile(bp.location?.uri.fsPath, state.original) &&
          (!blank || blank.keep[bp.location.range.start.line]))
          .map(bp => ({ line: bp.location.range.start.line + 1,
            condition: bp.condition, hitCondition: bp.hitCondition, logMessage: bp.logMessage }));
        if (!state.breakpointsSet && breakpoints.length === 0) return;
        if (blank) {
          if (state.stopped) return;
          if (state.breakpointsSet) await call('dbclear', 0, ['in', state.temp]);
          state.breakpointsSet = breakpoints.length > 0;
          for (const breakpoint of breakpoints) {
            await call('dbstop', 0, ['in', state.temp, 'at', String(breakpoint.line),
              ...(breakpoint.condition ? ['if', breakpoint.condition] : [])]);
          }
          if (state.breakpointsSet) {
            const encoded = await query(`feval(@(b) jsonencode([b.line]),dbstatus(${matlabStringLiteral(blank.name)},'-completenames'))`,
              'Read temporary breakpoints');
            const actualLines = [JSON.parse(encoded)].flat();
            const missing = breakpoints.find(breakpoint => !actualLines.includes(breakpoint.line));
            if (missing) throw new Error(`MATLAB did not place the section breakpoint on line ${missing.line}. Choose an executable line.`);
          }
          return;
        }
        if (!state.executing && breakpoints.length) {
          let previous;
          try { previous = await fs.readFile(state.temp, 'utf8'); } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
          if (previous !== source) await fs.writeFile(state.temp, source, 'utf8');
        }
        session ??= await step('Start MATLAB debugger', () => ensureMatlabDebugSession(this.vscode));
        checkSource();
        if (state.closed || state.stopped || state.sourceChanged) return;
        state.breakpointsSet = true;
        const result = await step('Set temporary breakpoints', () => session.customRequest('setBreakpoints', {
          source: { path: state.temp }, breakpoints, sourceModified: false
        }));
        const rejected = result?.breakpoints?.filter(bp => !bp.verified) ?? [];
        if (rejected.length) throw new Error('MATLAB could not place a section breakpoint: ' + (rejected[0].message ?? 'choose an executable line.'));
      };
      const scheduleSync = () => {
        queue = queue.then(sync);
        queue = queue.catch(error => { void this.vscode.window.showWarningMessage(error.message); });
      };
      subscriptions.push(this.vscode.debug.onDidChangeBreakpoints(event => {
        if ([...event.added, ...event.changed, ...event.removed].some(bp => sameFile(bp.location?.uri.fsPath, state.original))) scheduleSync();
      }));
      const observeSource = changed => {
        if (state.closed || !sameFile(changed.fileName, state.original)) return;
        currentDocument = changed;
        const wasChanged = state.sourceChanged;
        checkSource();
        if (wasChanged && !state.sourceChanged) scheduleSync();
      };
      subscriptions.push(this.vscode.workspace.onDidChangeTextDocument(event => {
        if (event.contentChanges.length) observeSource(event.document);
      }), this.vscode.workspace.onDidSaveTextDocument(observeSource),
      this.vscode.workspace.onDidOpenTextDocument(observeSource),
      this.vscode.workspace.onDidCloseTextDocument(closed => {
        if (closed === currentDocument) {
          currentDocument = undefined;
          state.sourceChanged = true;
        }
      }));
      currentDocument = this.vscode.workspace.textDocuments?.find(doc => sameFile(doc.fileName, state.original)) ?? document;
      // The debug adapter handles Stop. A terminated debug session may also mean
      // a normal debugger exit while MATLAB is still completing the section.
      queue = queue.then(sync);
      await queue;
      if (state.stopped || this.disposed) throw new Error('Execution was stopped before the section could run.');
      if (blank && connectionLost) throw new Error('The MATLAB connection changed before the section could run.');
      if (mvm.isDebugging() || mvm.isBusy?.()) throw new Error('MATLAB started another operation. Retry when it is idle.');
      state.executing = true;
      if (blank) await step('Execute temporary section script', () =>
        this.adapter.callMatlab(() => mvm.eval(blank.name, true, undefined, 'section')));
      else await call('matlab.internal.editor.evaluateCode', 0, args, true);
      if (state.stopped) throw new Error('MATLAB section execution was stopped.');
    } finally {
      state.closed = true;
      subscriptions.forEach(item => item.dispose());
      // The initial sync error already propagates through the try block.
      await Promise.allSettled([queue]);
      if (state.breakpointsSet) {
        try {
          if (blank ? canCleanBlank() : mvm.getMatlabState?.() === 'connected') await call('dbclear', 0, ['in', state.temp]);
        } catch (error) {
          void this.vscode.window.showWarningMessage('Unable to clear temporary MATLAB breakpoints: ' + error.message);
        }
      }
      if (this.adapter.sectionDebugSource === state) this.adapter.sectionDebugSource = undefined;
      if (blank) {
        try {
          if (canCleanBlank() && (!state.executing || await blank.closeEditorCopy(call))) {
            const retainedFolder = await blank.dispose(call, canCleanBlank);
            if (retainedFolder) {
              void this.vscode.window.showInformationMessage('MATLAB section temporary directory contains additional files or folders and was retained: ' + retainedFolder);
            }
          }
        }
        catch (error) { void this.vscode.window.showWarningMessage('Unable to clean up the MATLAB section copy: ' + error.message); }
      }
      connectionListener?.dispose();
      this.state = undefined;
      if (this.disposed) this.tracker.dispose();
    }
  }

  stop () {
    const state = this.state;
    if (!state || state.closed || state.stopped) return;
    state.stopped = true;
    if (!state.executing) return;
    if (state.mvm.isDebugging()) {
      void this.adapter.callMatlab(() => state.mvm.eval('dbquit', false)).catch(() => {
        if (!state.closed && this.state === state) state.mvm.interrupt();
      });
    } else state.mvm.interrupt();
  }

  dispose () {
    this.disposed = true;
    if (this.state) this.stop();
    else this.tracker.dispose();
  }
}

module.exports = { SectionDebugRunner, mapDebugMessage };
