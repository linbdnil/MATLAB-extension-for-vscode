'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  SECTION_BAR_CONTENT,
  SECTION_BAR_GAP,
  SECTION_BAR_WIDTH,
  SECTION_LANE_WIDTH,
  SECTION_STYLE_BACKGROUND,
  SECTION_STYLE_LINE,
  SECTION_STYLE_MATLAB_ENHANCED,
  SectionBarController,
  createAttachmentRanges,
  createBackgroundRanges,
  createEnhancedMatlabRanges,
  createSectionBarRenderOptions,
  createVisibleSectionLines,
  isMatlabScriptDocument
} = require('../../services/sections/view/SectionBarController');

class Range {
  constructor (startLine, startCharacter, endLine, endCharacter) {
    this.start = { line: startLine, character: startCharacter };
    this.end = { line: endLine, character: endCharacter };
  }
}

function documentForLines (lines) {
  return {
    lineCount: lines.length,
    lineAt: line => ({ text: lines[line] })
  };
}

test('shows section visuals only in MATLAB script files', () => {
  assert.equal(isMatlabScriptDocument(documentForLines([
    '',
    '% script title',
    '%% First section',
    'value = 1;',
    'function localHelper()',
    'end'
  ])), true);

  assert.equal(isMatlabScriptDocument(documentForLines([
    '',
    '% function help',
    '%% Function section',
    'function [value] = calculate(input)'
  ])), false);

  assert.equal(isMatlabScriptDocument(documentForLines([
    '%{',
    'function textInsideComment()',
    '%}',
    'classdef Example'
  ])), false);

  assert.equal(isMatlabScriptDocument(documentForLines([
    '%{',
    'classdef textInsideComment',
    '%}',
    'result = functionCall(value);'
  ])), true);
});

test('uses a fixed five-pixel content marker', () => {
  const options = createSectionBarRenderOptions();
  assert.equal(SECTION_BAR_WIDTH + SECTION_BAR_GAP, 5);
  assert.equal(SECTION_LANE_WIDTH, 5);
  assert.equal(options.before.contentText, SECTION_BAR_CONTENT);
  assert.equal(options.before.width, '3px');
  assert.equal(options.before.height, '100%');
  assert.equal(options.before.margin, '0 2px 0 0');
  assert.equal(options.before.backgroundColor, 'rgb(38,140,221)');

  const afterOptions = createSectionBarRenderOptions(
    'transparent',
    SECTION_BAR_WIDTH,
    SECTION_BAR_GAP,
    'after'
  );
  assert.equal(afterOptions.before, undefined);
  assert.equal(afterOptions.after.width, '3px');
  assert.equal(afterOptions.after.height, '100%');
  assert.equal(afterOptions.after.margin, '0 2px 0 0');
});

test('clips official section lines to visible ranges without duplicates', () => {
  const editor = {
    document: { lineCount: 9 },
    visibleRanges: [
      new Range(2, 0, 5, 0),
      new Range(5, 0, 8, 0)
    ]
  };
  assert.deepEqual(createVisibleSectionLines(editor, 4, 6), [4, 5, 6]);
});

test('uses non-empty text and line-break ranges, including a final empty line', () => {
  const lines = ['alpha', '', 'beta', ''];
  const editor = {
    document: {
      lineCount: lines.length,
      lineAt: line => ({ text: lines[line] })
    }
  };
  const attachments = createAttachmentRanges({ Range }, editor, [0, 1, 2, 3]);

  assert.deepEqual(attachments.before, [
    new Range(0, 0, 0, 5),
    new Range(1, 0, 2, 0),
    new Range(2, 0, 2, 4)
  ]);
  assert.deepEqual(attachments.after, [new Range(2, 4, 3, 0)]);
  for (const range of [...attachments.before, ...attachments.after]) {
    assert.notDeepEqual(range.start, range.end);
  }
});

test('creates zero-width anchors for whole-line background decoration', () => {
  assert.deepEqual(createBackgroundRanges({ Range }, [1, 2, 3]), [
    new Range(1, 0, 1, 0),
    new Range(2, 0, 2, 0),
    new Range(3, 0, 3, 0)
  ]);
});

test('builds enhanced MATLAB boundaries from official section ranges', () => {
  const editor = {
    document: { lineCount: 13 },
    visibleRanges: [new Range(0, 0, 12, 0)]
  };
  const sectionRanges = [
    { range: new Range(0, 0, 12, 0), isExplicit: false },
    { range: new Range(1, 0, 3, 0), isExplicit: true },
    { range: new Range(5, 0, 7, 0), isExplicit: true },
    { range: new Range(9, 0, 11, 0), isExplicit: true }
  ];

  assert.deepEqual(
    createEnhancedMatlabRanges({ Range }, editor, sectionRanges, sectionRanges[2]),
    {
      enhancedActiveTop: [new Range(5, 0, 5, 0)],
      enhancedActiveBottom: [new Range(7, 0, 7, 0)],
      enhancedInactiveTop: [new Range(1, 0, 1, 0), new Range(9, 0, 9, 0)],
      enhancedInactiveBottom: [new Range(3, 0, 3, 0), new Range(11, 0, 11, 0)],
      enhancedHeading: [
        new Range(1, 0, 1, 0),
        new Range(5, 0, 5, 0),
        new Range(9, 0, 9, 0)
      ],
      enhancedBackground: [
        new Range(5, 0, 5, 0),
        new Range(6, 0, 6, 0),
        new Range(7, 0, 7, 0)
      ]
    }
  );
});

test('keeps active top and bottom boundaries independent for adjacent sections', () => {
  const editor = {
    document: { lineCount: 7 },
    visibleRanges: [new Range(0, 0, 6, 0)]
  };
  const sectionRanges = [
    { range: new Range(0, 0, 6, 0), isExplicit: false },
    { range: new Range(1, 0, 2, 0), isExplicit: true },
    { range: new Range(3, 0, 5, 0), isExplicit: true }
  ];

  const result = createEnhancedMatlabRanges(
    { Range },
    editor,
    sectionRanges,
    sectionRanges[1]
  );
  assert.deepEqual(result.enhancedActiveTop, [new Range(1, 0, 1, 0)]);
  assert.deepEqual(result.enhancedActiveBottom, [new Range(2, 0, 2, 0)]);
});

test('colors the active official section and reserves transparent space elsewhere', () => {
  const calls = new Map();
  const decorations = [];
  const disposableEvent = () => ({ dispose () {} });
  const editor = {
    document: {
      languageId: 'matlab',
      lineCount: 6,
      lineAt: line => ({ text: line === 2 || line === 5 ? '' : `line ${line}` })
    },
    visibleRanges: [new Range(0, 0, 5, 0)],
    setDecorations: (decoration, ranges) => calls.set(decoration, ranges)
  };
  const vscodeApi = {
    Range,
    DecorationRangeBehavior: { ClosedClosed: 0 },
    window: {
      activeTextEditor: editor,
      visibleTextEditors: [editor],
      createTextEditorDecorationType: options => {
        const decoration = { options, dispose () {} };
        decorations.push(decoration);
        return decoration;
      },
      onDidChangeTextEditorSelection: disposableEvent,
      onDidChangeTextEditorVisibleRanges: disposableEvent,
      onDidChangeActiveTextEditor: disposableEvent,
      onDidChangeVisibleTextEditors: disposableEvent,
      onDidChangeWindowState: disposableEvent
    },
    workspace: {
      getConfiguration: () => ({
        get: (key, defaultValue) => key === 'sectionBar.style' ? 'bar' : defaultValue
      }),
      onDidChangeTextDocument: disposableEvent,
      onDidChangeConfiguration: disposableEvent
    }
  };
  const sectionProvider = {
    getSectionForEditor: () => ({
      status: 'ready',
      section: { range: new Range(1, 0, 5, 0) }
    }),
    onDidUpdate: disposableEvent
  };

  const controller = new SectionBarController(vscodeApi, sectionProvider);
  assert.deepEqual(calls.get(decorations[0]), [
    new Range(1, 0, 1, 6),
    new Range(2, 0, 3, 0),
    new Range(3, 0, 3, 6),
    new Range(4, 0, 4, 6)
  ]);
  assert.deepEqual(calls.get(decorations[1]), [new Range(0, 0, 0, 6)]);
  assert.deepEqual(calls.get(decorations[2]), [new Range(4, 6, 5, 0)]);
  assert.deepEqual(calls.get(decorations[3]), []);
  assert.equal(decorations[0].options.isWholeLine, undefined);
  assert.ok('after' in decorations[2].options);
  assert.equal(decorations.length, 12);
  assert.equal(decorations[6].options.borderWidth, '2px 0 0 0');
  assert.equal(decorations[6].options.borderColor, 'rgb(38, 140, 221)');
  assert.equal(decorations[7].options.borderWidth, '0 0 1px 0');
  assert.equal(decorations[7].options.borderColor, 'rgb(88, 166, 224)');
  assert.equal(decorations[8].options.borderWidth, '1px 0 0 0');
  assert.equal(decorations[9].options.borderWidth, '0 0 1px 0');
  assert.equal(decorations[10].options.fontWeight, '700');
  assert.equal(decorations[11].options.backgroundColor, 'rgba(38, 140, 221, 0.06)');
  controller.dispose();
});

test('background style shades the active official section without bar ranges', () => {
  const calls = new Map();
  const decorations = [];
  const disposableEvent = () => ({ dispose () {} });
  let style = SECTION_STYLE_BACKGROUND;
  let enhancedBackgroundEnabled = true;
  let enhancedTopBorderEnabled = true;
  let enhancedBottomBorderEnabled = true;
  const editor = {
    document: {
      languageId: 'matlab',
      lineCount: 5,
      lineAt: line => ({ text: line === 2 ? '' : `line ${line}` })
    },
    visibleRanges: [new Range(0, 0, 4, 0)],
    setDecorations: (decoration, ranges) => calls.set(decoration, ranges)
  };
  const vscodeApi = {
    Range,
    DecorationRangeBehavior: { ClosedClosed: 0 },
    window: {
      activeTextEditor: editor,
      visibleTextEditors: [editor],
      createTextEditorDecorationType: options => {
        const decoration = { options, dispose () {} };
        decorations.push(decoration);
        return decoration;
      },
      onDidChangeTextEditorSelection: disposableEvent,
      onDidChangeTextEditorVisibleRanges: disposableEvent,
      onDidChangeActiveTextEditor: disposableEvent,
      onDidChangeVisibleTextEditors: disposableEvent,
      onDidChangeWindowState: disposableEvent
    },
    workspace: {
      getConfiguration: () => ({
        get: (key, defaultValue) => {
          if (key === 'sectionBar.style') return style;
          if (key === 'sectionBar.enhancedBackgroundEnabled') {
            return enhancedBackgroundEnabled;
          }
          if (key === 'sectionBar.enhancedTopBorderEnabled') {
            return enhancedTopBorderEnabled;
          }
          if (key === 'sectionBar.enhancedBottomBorderEnabled') {
            return enhancedBottomBorderEnabled;
          }
          return defaultValue;
        }
      }),
      onDidChangeTextDocument: disposableEvent,
      onDidChangeConfiguration: disposableEvent
    }
  };
  const sectionProvider = {
    getSectionForEditor: () => ({
      status: 'ready',
      section: { range: new Range(1, 0, 3, 0), isExplicit: true },
      sectionRanges: [
        { range: new Range(0, 0, 4, 0), isExplicit: false },
        { range: new Range(1, 0, 3, 0), isExplicit: true }
      ]
    }),
    onDidUpdate: disposableEvent
  };

  const controller = new SectionBarController(vscodeApi, sectionProvider);
  assert.equal(decorations.length, 12);
  assert.equal(decorations[4].options.isWholeLine, true);
  assert.equal(decorations[4].options.backgroundColor, 'rgba(38, 140, 221, 0.12)');
  for (const decoration of decorations.slice(0, 4)) {
    assert.deepEqual(calls.get(decoration), []);
  }
  assert.deepEqual(calls.get(decorations[4]), [
    new Range(1, 0, 1, 0),
    new Range(2, 0, 2, 0),
    new Range(3, 0, 3, 0)
  ]);

  style = SECTION_STYLE_MATLAB_ENHANCED;
  controller.refreshEditor(editor);
  assert.deepEqual(calls.get(decorations[6]), [new Range(1, 0, 1, 0)]);
  assert.deepEqual(calls.get(decorations[7]), [new Range(3, 0, 3, 0)]);
  assert.deepEqual(calls.get(decorations[10]), [new Range(1, 0, 1, 0)]);
  assert.deepEqual(calls.get(decorations[11]), [
    new Range(1, 0, 1, 0),
    new Range(2, 0, 2, 0),
    new Range(3, 0, 3, 0)
  ]);

  enhancedBackgroundEnabled = false;
  controller.refreshEditor(editor);
  assert.deepEqual(calls.get(decorations[11]), []);

  enhancedTopBorderEnabled = false;
  controller.refreshEditor(editor);
  assert.deepEqual(calls.get(decorations[6]), []);
  assert.deepEqual(calls.get(decorations[7]), [new Range(3, 0, 3, 0)]);

  enhancedBottomBorderEnabled = false;
  controller.refreshEditor(editor);
  assert.deepEqual(calls.get(decorations[7]), []);
  controller.dispose();
});

test('line style uses a whole-line left border without content or width insertion', () => {
  const calls = new Map();
  const decorations = [];
  const disposableEvent = () => ({ dispose () {} });
  const editor = {
    document: {
      languageId: 'matlab',
      lineCount: 4,
      lineAt: line => ({ text: line === 2 ? '' : `line ${line}` })
    },
    visibleRanges: [new Range(0, 0, 3, 0)],
    setDecorations: (decoration, ranges) => calls.set(decoration, ranges)
  };
  const vscodeApi = {
    Range,
    DecorationRangeBehavior: { ClosedClosed: 0 },
    window: {
      activeTextEditor: editor,
      visibleTextEditors: [editor],
      createTextEditorDecorationType: options => {
        const decoration = { options, dispose () {} };
        decorations.push(decoration);
        return decoration;
      },
      onDidChangeTextEditorSelection: disposableEvent,
      onDidChangeTextEditorVisibleRanges: disposableEvent,
      onDidChangeActiveTextEditor: disposableEvent,
      onDidChangeVisibleTextEditors: disposableEvent,
      onDidChangeWindowState: disposableEvent
    },
    workspace: {
      getConfiguration: () => ({
        get: (key, defaultValue) => key === 'sectionBar.style'
          ? SECTION_STYLE_LINE
          : defaultValue
      }),
      onDidChangeTextDocument: disposableEvent,
      onDidChangeConfiguration: disposableEvent
    }
  };
  const sectionProvider = {
    getSectionForEditor: () => ({
      status: 'ready',
      section: { range: new Range(1, 0, 3, 0) }
    }),
    onDidUpdate: disposableEvent
  };

  const controller = new SectionBarController(vscodeApi, sectionProvider);
  const lineDecoration = decorations[5];
  assert.equal(decorations.length, 12);
  assert.equal(lineDecoration.options.isWholeLine, true);
  assert.equal(lineDecoration.options.borderStyle, 'solid');
  assert.equal(lineDecoration.options.borderWidth, '0 0 0 2px');
  assert.equal(lineDecoration.options.borderColor, 'rgb(38, 140, 221)');
  assert.equal(lineDecoration.options.before, undefined);
  assert.equal(lineDecoration.options.after, undefined);
  assert.deepEqual(calls.get(lineDecoration), [
    new Range(1, 0, 1, 0),
    new Range(2, 0, 2, 0),
    new Range(3, 0, 3, 0)
  ]);
  controller.dispose();
});

test('retains the last ready background while dirty and clears it at the configured timeout', () => {
  const calls = new Map();
  const decorations = [];
  const scheduled = [];
  const clearedTimers = [];
  const disposableEvent = () => ({ dispose () {} });
  let result = {
    status: 'ready',
    section: { range: new Range(1, 0, 3, 0) }
  };
  const editor = {
    document: {
      languageId: 'matlab',
      lineCount: 5,
      lineAt: line => ({ text: `line ${line}` })
    },
    visibleRanges: [new Range(0, 0, 4, 0)],
    setDecorations: (decoration, ranges) => calls.set(decoration, ranges)
  };
  const vscodeApi = {
    Range,
    DecorationRangeBehavior: { ClosedClosed: 0 },
    window: {
      activeTextEditor: editor,
      visibleTextEditors: [editor],
      createTextEditorDecorationType: options => {
        const decoration = { options, dispose () {} };
        decorations.push(decoration);
        return decoration;
      },
      onDidChangeTextEditorSelection: disposableEvent,
      onDidChangeTextEditorVisibleRanges: disposableEvent,
      onDidChangeActiveTextEditor: disposableEvent,
      onDidChangeVisibleTextEditors: disposableEvent,
      onDidChangeWindowState: disposableEvent
    },
    workspace: {
      getConfiguration: () => ({
        get: (key, defaultValue) => {
          if (key === 'sectionBar.style') return SECTION_STYLE_BACKGROUND;
          if (key === 'sectionBar.staleTimeoutMs') return 750;
          return defaultValue;
        }
      }),
      onDidChangeTextDocument: disposableEvent,
      onDidChangeConfiguration: disposableEvent
    }
  };
  const sectionProvider = {
    getSectionForEditor: () => result,
    onDidUpdate: disposableEvent
  };
  const timers = {
    setTimeout: (callback, delay) => {
      const timer = { callback, delay };
      scheduled.push(timer);
      return timer;
    },
    clearTimeout: timer => clearedTimers.push(timer)
  };

  const controller = new SectionBarController(vscodeApi, sectionProvider, timers);
  const background = decorations[4];
  const readyRanges = calls.get(background);
  result = { status: 'notReady' };
  controller.refreshEditor(editor);
  controller.refreshEditor(editor);

  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].delay, 750);
  assert.equal(calls.get(background), readyRanges);

  scheduled[0].callback();
  assert.deepEqual(calls.get(background), []);
  assert.deepEqual(clearedTimers, []);
  controller.dispose();
});

test('a fresh official result atomically replaces retained background and cancels timeout', () => {
  const calls = new Map();
  const decorations = [];
  const scheduled = [];
  const clearedTimers = [];
  const disposableEvent = () => ({ dispose () {} });
  let result = {
    status: 'ready',
    section: { range: new Range(0, 0, 1, 0) }
  };
  const editor = {
    document: {
      languageId: 'matlab',
      lineCount: 5,
      lineAt: line => ({ text: `line ${line}` })
    },
    visibleRanges: [new Range(0, 0, 4, 0)],
    setDecorations: (decoration, ranges) => calls.set(decoration, ranges)
  };
  const vscodeApi = {
    Range,
    DecorationRangeBehavior: { ClosedClosed: 0 },
    window: {
      activeTextEditor: editor,
      visibleTextEditors: [editor],
      createTextEditorDecorationType: options => {
        const decoration = { options, dispose () {} };
        decorations.push(decoration);
        return decoration;
      },
      onDidChangeTextEditorSelection: disposableEvent,
      onDidChangeTextEditorVisibleRanges: disposableEvent,
      onDidChangeActiveTextEditor: disposableEvent,
      onDidChangeVisibleTextEditors: disposableEvent,
      onDidChangeWindowState: disposableEvent
    },
    workspace: {
      getConfiguration: () => ({
        get: (key, defaultValue) => key === 'sectionBar.style'
          ? SECTION_STYLE_BACKGROUND
          : defaultValue
      }),
      onDidChangeTextDocument: disposableEvent,
      onDidChangeConfiguration: disposableEvent
    }
  };
  const sectionProvider = {
    getSectionForEditor: () => result,
    onDidUpdate: disposableEvent
  };
  const timers = {
    setTimeout: (callback, delay) => {
      const timer = { callback, delay };
      scheduled.push(timer);
      return timer;
    },
    clearTimeout: timer => clearedTimers.push(timer)
  };

  const controller = new SectionBarController(vscodeApi, sectionProvider, timers);
  result = { status: 'notReady' };
  controller.refreshEditor(editor);
  result = {
    status: 'ready',
    section: { range: new Range(2, 0, 4, 0) }
  };
  controller.refreshEditor(editor);

  assert.deepEqual(clearedTimers, [scheduled[0]]);
  assert.deepEqual(calls.get(decorations[4]), [
    new Range(2, 0, 2, 0),
    new Range(3, 0, 3, 0),
    new Range(4, 0, 4, 0)
  ]);
  scheduled[0].callback();
  assert.deepEqual(calls.get(decorations[4]), [
    new Range(2, 0, 2, 0),
    new Range(3, 0, 3, 0),
    new Range(4, 0, 4, 0)
  ]);
  controller.dispose();
});
