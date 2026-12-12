'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { matlabStringLiteral } = require('../../matlab/MatlabSession');

// Query MATLAB's parser for complete local functions, including their closing end.
// A table with a single row becomes a flat array in MATLAB's JSON encoding.
function functionRangeQuery (file) {
  const tree = "mtree(" + matlabStringLiteral(file) + ",'-file')";
  return "feval(@(t) jsonencode(struct('invalid',anykind(t,'ERR'),'classFile',anykind(t,'CLASSDEF')," +
    "'ranges',feval(@(f) [pos2lc(t,lefttreepos(f)),pos2lc(t,righttreepos(f))]," +
    "mtfind(t,'Kind','FUNCTION')))), " + tree + ")";
}

class BlankSection {
  constructor () {
    this.name = 'mctSection_' + randomUUID().replaceAll('-', '');
  }

  async prepare (source, start, end, query, call) {
    this.folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-section-'));
    this.file = path.join(this.folder, this.name + '.m');
    const lines = source.split(/\r\n|\r|\n/u);
    const keep = lines.map((_, i) => i >= start && i <= end);
    // Ordinary scripts need no parse of unrelated (possibly unfinished) sections.
    if (/^[\t ]*(?:function|classdef)\b/mu.test(source)) {
      this.text = source;
      await fs.writeFile(this.file, source, 'utf8');
      const info = JSON.parse(await query(functionRangeQuery(this.file)));
      if (info.invalid || info.classFile) {
        throw new Error('Blank-copy execution requires a script with identifiable local functions. Use evaluateCode for this document.');
      }
      const ranges = typeof info.ranges[0] === 'number' ? [info.ranges] : info.ranges;
      const functions = new Set();
      for (const [first, last] of ranges) {
        for (let i = first - 1; i < last; i++) functions.add(i);
      }
      if (ranges.length && !lines.some((line, i) => keep[i] && !functions.has(i) && /^\s*[^%\s]/u.test(line))) {
        throw new Error('Choose a section containing script statements, or use evaluateCode.');
      }
      for (const i of functions) keep[i] = true;
    }
    this.keep = keep;
    this.text = lines.map((line, i) => keep[i] ? line : '').join('\n');
    await fs.writeFile(this.file, this.text, 'utf8');
    // Calling by name preserves pwd; run(absolutePath) changes it during execution.
    this.pathRequested = true;
    await call('addpath', 0, [this.folder, '-end']);
    const resolved = (await call('which', 1, [this.name]))?.result?.[0];
    if (!resolved || path.relative(this.file, resolved) !== '') throw new Error('MATLAB cannot resolve the section copy.');
  }

  async closeEditorCopy (call) {
    const file = matlabStringLiteral(this.file);
    const doc = `matlab.desktop.editor.findOpenDocument(${file})`;
    const sameFilename = process.platform === 'win32' ? 'strcmpi' : 'strcmp';
    // Keep the availability, modified-buffer and debug checks in the same MATLAB request as close.
    const code = `if ~system_dependent('IsDebugMode')
      if ~matlab.desktop.editor.isEditorAvailable(), disp('safe');
      elseif isempty(${doc}), disp('safe');
      elseif ${sameFilename}(${doc}.Filename,${file}) && ~${doc}.Modified
        close(${doc});
        if isempty(${doc}), disp('safe'); end
      end
    end`;
    const reply = await call('evalc', 1, [code]);
    return reply?.result?.[0]?.trim() === 'safe';
  }

  async dispose (call, canClean) {
    if (!canClean()) return;
    let retainedFolder;
    try {
      if (this.pathRequested) await call('rmpath', 0, [this.folder]);
    } finally {
      if (canClean() && this.file) {
        let contents;
        try { contents = await fs.readFile(this.file, 'utf8'); } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        // A saved edit belongs to the user just as an unsaved Editor buffer does.
        if (canClean() && (contents === undefined || this.text === undefined || contents === this.text)) {
          await fs.rm(this.file, { force: true });
        }
      }
      if (canClean() && this.folder) {
        try {
          await fs.rmdir(this.folder);
        } catch (error) {
          if (error.code !== 'ENOTEMPTY') throw error;
          retainedFolder = this.folder;
        }
      }
    }
    return retainedFolder;
  }
}

module.exports = { BlankSection };
