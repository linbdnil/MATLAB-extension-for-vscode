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
    await fs.writeFile(this.file, lines.map((line, i) => keep[i] ? line : '').join('\n'), 'utf8');
    // Calling by name preserves pwd; run(absolutePath) changes it during execution.
    this.pathRequested = true;
    await call('addpath', 0, [this.folder, '-end']);
    const resolved = (await call('which', 1, [this.name]))?.result?.[0];
    if (!resolved || path.relative(this.file, resolved) !== '') throw new Error('MATLAB cannot resolve the section copy.');
  }

  async dispose (call, connected) {
    try {
      if (this.pathRequested && connected) await call('rmpath', 0, [this.folder]);
    } finally {
      if (this.file) await fs.rm(this.file, { force: true });
      if (this.folder) await fs.rmdir(this.folder);
    }
  }
}

module.exports = { BlankSection };
