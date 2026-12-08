'use strict';

const CONFIGURATION_SECTION = 'matlabConciseOpen';
const MATLAB_LANGUAGE_ID = 'matlab';
const SECTION_BLUE = 'rgb(38,140,221)';
const SECTION_BAR_WIDTH = 3;
const SECTION_BAR_GAP = 2;
const SECTION_LANE_WIDTH = SECTION_BAR_WIDTH + SECTION_BAR_GAP;
const SECTION_BAR_CONTENT = '\u200b';
const SECTION_STYLE_BACKGROUND = 'background';
const SECTION_STYLE_BAR = 'bar';
const SECTION_STYLE_LINE = 'line';
const SECTION_STYLE_MATLAB_ENHANCED = 'matlabEnhanced';
const DEFAULT_SECTION_BACKGROUND = 'rgba(38, 140, 221, 0.12)';
const DEFAULT_ENHANCED_BACKGROUND = 'rgba(38, 140, 221, 0.06)';
const DEFAULT_ENHANCED_TOP_BORDER_WIDTH = 2;
const DEFAULT_ENHANCED_BOTTOM_BORDER_WIDTH = 1;
const DEFAULT_ENHANCED_TOP_BORDER_COLOR = 'rgb(38, 140, 221)';
const DEFAULT_ENHANCED_BOTTOM_BORDER_COLOR = 'rgb(88, 166, 224)';
const DEFAULT_SECTION_LINE_COLOR = 'rgb(38, 140, 221)';
const DEFAULT_SECTION_LINE_WIDTH = 2;
const ENHANCED_LIGHT_GREY = 'rgb(136, 136, 136)';
const ENHANCED_DARK_GREY = 'rgb(166, 166, 166)';
const DEFAULT_STALE_TIMEOUT_MS = 2000;
const MAX_STALE_TIMEOUT_MS = 60000;

function createSectionBarRenderOptions (
  backgroundColor = SECTION_BLUE,
  width = SECTION_BAR_WIDTH,
  gap = SECTION_BAR_GAP,
  placement = 'before'
) {
  return {
    [placement]: {
      contentText: SECTION_BAR_CONTENT,
      color: 'transparent',
      backgroundColor,
      width: `${width}px`,
      height: '100%',
      margin: `0 ${gap}px 0 0`
    }
  };
}

function createVisibleSectionLines (editor, startLine, endLine) {
  const lines = [];
  const seenLines = new Set();
  const lastDocumentLine = editor.document.lineCount - 1;

  for (const visibleRange of editor.visibleRanges ?? []) {
    const firstLine = Math.max(startLine, visibleRange.start.line);
    const lastLine = Math.min(endLine, visibleRange.end.line, lastDocumentLine);
    for (let line = firstLine; line <= lastLine; line++) {
      if (!seenLines.has(line)) {
        seenLines.add(line);
        lines.push(line);
      }
    }
  }

  return lines;
}

function createVisibleLines (editor) {
  return createVisibleSectionLines(editor, 0, Number.MAX_SAFE_INTEGER);
}

function createBackgroundRanges (vscodeApi, lines) {
  return lines.map(line => new vscodeApi.Range(line, 0, line, 0));
}

function createEnhancedMatlabRanges (vscodeApi, editor, sectionRanges, activeSection) {
  const startLines = new Set(sectionRanges.map(section => section.range.start.line));
  const endLines = new Set(sectionRanges.map(section => section.range.end.line));
  const activeStart = activeSection.range.start.line;
  const activeEnd = activeSection.range.end.line;
  const lastSectionLine = Math.max(...endLines);
  const visibleLines = new Set(createVisibleLines(editor));
  const rangesFor = lines => createBackgroundRanges(
    vscodeApi,
    [...lines].filter(line => visibleLines.has(line))
  );

  const activeTop = new Set([activeStart]);
  const activeBottom = new Set([activeEnd]);

  const inactiveTop = new Set([...startLines].filter(line =>
    line !== activeStart && line !== activeEnd + 1
  ));
  const inactiveBottom = new Set([...endLines].filter(line =>
    line !== activeEnd &&
    line !== activeStart - 1 &&
    !startLines.has(line + 1)
  ));

  activeTop.delete(0);
  inactiveTop.delete(0);
  activeBottom.delete(lastSectionLine);
  inactiveBottom.delete(lastSectionLine);

  const explicitHeadings = new Set(sectionRanges
    .filter(section => section.isExplicit === true)
    .map(section => section.range.start.line));
  const activeLines = createVisibleSectionLines(editor, activeStart, activeEnd);

  return {
    enhancedActiveTop: rangesFor(activeTop),
    enhancedActiveBottom: rangesFor(activeBottom),
    enhancedInactiveTop: rangesFor(inactiveTop),
    enhancedInactiveBottom: rangesFor(inactiveBottom),
    enhancedHeading: rangesFor(explicitHeadings),
    enhancedBackground: createBackgroundRanges(vscodeApi, activeLines)
  };
}

function isMatlabScriptDocument (document) {
  let inBlockComment = false;

  for (let line = 0; line < document.lineCount; line++) {
    const trimmed = document.lineAt(line).text.trimStart();

    if (inBlockComment) {
      if (/^%\}/u.test(trimmed)) {
        inBlockComment = false;
      }
      continue;
    }

    if (/^%\{/u.test(trimmed)) {
      inBlockComment = true;
      continue;
    }
    if (trimmed.length === 0 || trimmed.startsWith('%')) {
      continue;
    }

    return !/^(?:function(?:\s|\[|$)|classdef(?:\s|\(|$))/u.test(trimmed);
  }

  return true;
}

function createAttachmentRanges (vscodeApi, editor, lines) {
  const before = [];
  const after = [];
  const lastDocumentLine = editor.document.lineCount - 1;

  for (const line of lines) {
    const text = editor.document.lineAt(line).text;
    if (text.length > 0) {
      before.push(new vscodeApi.Range(line, 0, line, text.length));
    } else if (line < lastDocumentLine) {
      before.push(new vscodeApi.Range(line, 0, line + 1, 0));
    } else if (line > 0) {
      const previousLineLength = editor.document.lineAt(line - 1).text.length;
      after.push(new vscodeApi.Range(line - 1, previousLineLength, line, 0));
    }
  }

  return { before, after };
}

class SectionBarController {
  constructor (
    vscodeApi,
    sectionProvider,
    timers = { setTimeout, clearTimeout }
  ) {
    this.vscode = vscodeApi;
    this.sectionProvider = sectionProvider;
    this.timers = timers;
    this.windowFocused = true;
    this.editorStates = new Map();
    this.decorations = this.createDecorations();

    this.disposables = [
      this.vscode.window.onDidChangeTextEditorSelection(event => this.refreshEditor(event.textEditor)),
      this.vscode.window.onDidChangeTextEditorVisibleRanges(event => this.refreshEditor(event.textEditor)),
      this.vscode.window.onDidChangeActiveTextEditor(() => this.refreshVisibleEditors()),
      this.vscode.window.onDidChangeVisibleTextEditors(() => this.refreshVisibleEditors()),
      this.vscode.window.onDidChangeWindowState(state => {
        this.windowFocused = state.focused;
        this.refreshVisibleEditors();
      }),
      this.vscode.workspace.onDidChangeTextDocument(event => {
        for (const editor of this.vscode.window.visibleTextEditors) {
          if (editor.document === event.document) {
            this.refreshEditor(editor);
          }
        }
      }),
      this.sectionProvider.onDidUpdate(editor => {
        if (editor === undefined) {
          this.refreshVisibleEditors();
        } else {
          this.refreshEditor(editor);
        }
      }),
      this.vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration(`${CONFIGURATION_SECTION}.sectionBar`)) {
          this.clearAllEditorStates();
          this.disposeDecorations();
          this.decorations = this.createDecorations();
          this.refreshVisibleEditors();
        }
      })
    ];

    this.refreshVisibleEditors();
  }

  createDecorations () {
    const create = (backgroundColor, placement) =>
      this.vscode.window.createTextEditorDecorationType({
        ...createSectionBarRenderOptions(
          backgroundColor,
          SECTION_BAR_WIDTH,
          SECTION_BAR_GAP,
          placement
        ),
        rangeBehavior: this.vscode.DecorationRangeBehavior.ClosedClosed
      });

    const createBoundary = (borderWidth, borderColor, themed = false) =>
      this.vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        borderStyle: 'solid',
        borderWidth,
        borderColor,
        ...(themed
          ? {
              light: { borderColor: ENHANCED_LIGHT_GREY },
              dark: { borderColor: ENHANCED_DARK_GREY }
            }
          : {}),
        rangeBehavior: this.vscode.DecorationRangeBehavior.ClosedClosed
      });

    return {
      barBefore: create(SECTION_BLUE, 'before'),
      spacerBefore: create('transparent', 'before'),
      barAfter: create(SECTION_BLUE, 'after'),
      spacerAfter: create('transparent', 'after'),
      background: this.vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: this.getBackgroundColor(),
        rangeBehavior: this.vscode.DecorationRangeBehavior.ClosedClosed
      }),
      line: this.vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        borderStyle: 'solid',
        borderWidth: `0 0 0 ${this.getLineWidth()}px`,
        borderColor: this.getLineColor(),
        rangeBehavior: this.vscode.DecorationRangeBehavior.ClosedClosed
      }),
      enhancedActiveTop: createBoundary(
        `${this.getEnhancedTopBorderWidth()}px 0 0 0`,
        this.getEnhancedTopBorderColor()
      ),
      enhancedActiveBottom: createBoundary(
        `0 0 ${this.getEnhancedBottomBorderWidth()}px 0`,
        this.getEnhancedBottomBorderColor()
      ),
      enhancedInactiveTop: createBoundary('1px 0 0 0', ENHANCED_LIGHT_GREY, true),
      enhancedInactiveBottom: createBoundary('0 0 1px 0', ENHANCED_LIGHT_GREY, true),
      enhancedHeading: this.vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        fontWeight: '700',
        rangeBehavior: this.vscode.DecorationRangeBehavior.ClosedClosed
      }),
      enhancedBackground: this.vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: this.getEnhancedBackgroundColor(),
        rangeBehavior: this.vscode.DecorationRangeBehavior.ClosedClosed
      })
    };
  }

  setEditorDecorations (editor, rangesByDecoration = {}) {
    for (const [name, decoration] of Object.entries(this.decorations)) {
      editor.setDecorations(decoration, rangesByDecoration[name] ?? []);
    }
  }

  isEnabled () {
    return this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.enabled', true);
  }

  getStyle () {
    const style = this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.style', SECTION_STYLE_LINE);
    if (style === SECTION_STYLE_BAR ||
        style === SECTION_STYLE_BACKGROUND ||
        style === SECTION_STYLE_MATLAB_ENHANCED) {
      return style;
    }
    return SECTION_STYLE_LINE;
  }

  getBackgroundColor () {
    return this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.backgroundColor', DEFAULT_SECTION_BACKGROUND);
  }

  getEnhancedBackgroundColor () {
    return this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.enhancedBackgroundColor', DEFAULT_ENHANCED_BACKGROUND);
  }

  isEnhancedBackgroundEnabled () {
    return this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.enhancedBackgroundEnabled', false);
  }

  isEnhancedTopBorderEnabled () {
    return this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.enhancedTopBorderEnabled', true);
  }

  isEnhancedBottomBorderEnabled () {
    return this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.enhancedBottomBorderEnabled', true);
  }

  getEnhancedTopBorderWidth () {
    return this.getBoundedWidth(
      'sectionBar.enhancedTopBorderWidth',
      DEFAULT_ENHANCED_TOP_BORDER_WIDTH
    );
  }

  getEnhancedBottomBorderWidth () {
    return this.getBoundedWidth(
      'sectionBar.enhancedBottomBorderWidth',
      DEFAULT_ENHANCED_BOTTOM_BORDER_WIDTH
    );
  }

  getEnhancedBottomBorderColor () {
    return this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.enhancedBottomBorderColor', DEFAULT_ENHANCED_BOTTOM_BORDER_COLOR);
  }

  getEnhancedTopBorderColor () {
    return this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.enhancedTopBorderColor', DEFAULT_ENHANCED_TOP_BORDER_COLOR);
  }

  getBoundedWidth (setting, defaultValue) {
    const configured = Number(this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get(setting, defaultValue));
    if (!Number.isFinite(configured)) {
      return defaultValue;
    }
    return Math.max(1, Math.min(4, configured));
  }

  getLineColor () {
    return this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.lineColor', DEFAULT_SECTION_LINE_COLOR);
  }

  getLineWidth () {
    return this.getBoundedWidth('sectionBar.lineWidth', DEFAULT_SECTION_LINE_WIDTH);
  }

  getStaleTimeoutMs () {
    const configured = Number(this.vscode.workspace
      .getConfiguration(CONFIGURATION_SECTION)
      .get('sectionBar.staleTimeoutMs', DEFAULT_STALE_TIMEOUT_MS));
    if (!Number.isFinite(configured)) {
      return DEFAULT_STALE_TIMEOUT_MS;
    }
    return Math.max(0, Math.min(MAX_STALE_TIMEOUT_MS, Math.round(configured)));
  }

  clearEditorState (editor) {
    const state = this.editorStates.get(editor);
    if (state?.timer !== undefined) {
      this.timers.clearTimeout(state.timer);
    }
    this.editorStates.delete(editor);
  }

  clearAllEditorStates () {
    for (const editor of this.editorStates.keys()) {
      this.clearEditorState(editor);
    }
  }

  markEditorReady (editor) {
    const state = this.editorStates.get(editor);
    if (state?.timer !== undefined) {
      this.timers.clearTimeout(state.timer);
    }
    this.editorStates.set(editor, { hasReadyDecoration: true, timer: undefined });
  }

  retainLastReadyDecoration (editor) {
    const state = this.editorStates.get(editor);
    if (state?.hasReadyDecoration !== true) {
      return false;
    }
    if (state.timer !== undefined) {
      return true;
    }

    const timeoutMs = this.getStaleTimeoutMs();
    if (timeoutMs === 0) {
      this.editorStates.delete(editor);
      return false;
    }

    const timer = this.timers.setTimeout(() => {
      const currentState = this.editorStates.get(editor);
      if (currentState?.timer !== timer) {
        return;
      }
      this.editorStates.delete(editor);
      this.clearEditorColor(editor);
    }, timeoutMs);
    state.timer = timer;
    return true;
  }

  clearEditorColor (editor) {
    if (this.getStyle() === SECTION_STYLE_BAR &&
        this.isEnabled() &&
        editor.document.languageId === MATLAB_LANGUAGE_ID) {
      const visibleAttachments = createAttachmentRanges(
        this.vscode,
        editor,
        createVisibleLines(editor)
      );
      this.setEditorDecorations(
        editor,
        {
          spacerBefore: visibleAttachments.before,
          spacerAfter: visibleAttachments.after
        }
      );
      return;
    }
    this.setEditorDecorations(editor);
  }

  refreshVisibleEditors () {
    for (const editor of this.vscode.window.visibleTextEditors) {
      this.refreshEditor(editor);
    }
  }

  refreshEditor (editor) {
    if (editor === undefined) {
      return;
    }

    const enabledForMatlab = this.isEnabled() &&
      editor.document.languageId === MATLAB_LANGUAGE_ID &&
      isMatlabScriptDocument(editor.document);

    if (!enabledForMatlab) {
      this.clearEditorState(editor);
      this.setEditorDecorations(editor);
      return;
    }

    const active = this.windowFocused && editor === this.vscode.window.activeTextEditor;
    const sectionResult = active ? this.sectionProvider.getSectionForEditor(editor) : undefined;
    if (sectionResult?.status !== 'ready') {
      if (sectionResult?.status === 'notReady' && this.retainLastReadyDecoration(editor)) return;
      this.clearEditorState(editor);
      this.clearEditorColor(editor);
      return;
    }

    this.markEditorReady(editor);
    const style = this.getStyle();
    if (style === SECTION_STYLE_MATLAB_ENHANCED) {
      const ranges = createEnhancedMatlabRanges(this.vscode, editor, sectionResult.sectionRanges, sectionResult.section);
      if (!this.isEnhancedBackgroundEnabled()) ranges.enhancedBackground = [];
      if (!this.isEnhancedTopBorderEnabled()) {
        ranges.enhancedActiveTop = [];
        ranges.enhancedInactiveTop = [];
      }
      if (!this.isEnhancedBottomBorderEnabled()) {
        ranges.enhancedActiveBottom = [];
        ranges.enhancedInactiveBottom = [];
      }
      this.setEditorDecorations(editor, ranges);
      return;
    }

    const { start, end } = sectionResult.section.range;
    const sectionLines = createVisibleSectionLines(editor, start.line, end.line);
    if (style !== SECTION_STYLE_BAR) {
      this.setEditorDecorations(editor, { [style]: createBackgroundRanges(this.vscode, sectionLines) });
      return;
    }

    const visibleLines = createVisibleLines(editor);
    const sectionLineSet = new Set(sectionLines);
    const spacerLines = visibleLines.filter(line => !sectionLineSet.has(line));
    const sectionAttachments = createAttachmentRanges(this.vscode, editor, sectionLines);
    const spacerAttachments = createAttachmentRanges(this.vscode, editor, spacerLines);
    this.setEditorDecorations(
      editor,
      {
        barBefore: sectionAttachments.before,
        spacerBefore: spacerAttachments.before,
        barAfter: sectionAttachments.after,
        spacerAfter: spacerAttachments.after
      }
    );
  }

  dispose () {
    this.clearAllEditorStates();
    this.disposeDecorations();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }

  disposeDecorations () {
    for (const decoration of Object.values(this.decorations)) {
      decoration.dispose();
    }
  }
}

module.exports = {
  DEFAULT_ENHANCED_BACKGROUND,
  DEFAULT_ENHANCED_BOTTOM_BORDER_COLOR,
  DEFAULT_ENHANCED_BOTTOM_BORDER_WIDTH,
  DEFAULT_ENHANCED_TOP_BORDER_COLOR,
  DEFAULT_ENHANCED_TOP_BORDER_WIDTH,
  DEFAULT_SECTION_LINE_COLOR,
  DEFAULT_SECTION_LINE_WIDTH,
  DEFAULT_STALE_TIMEOUT_MS,
  DEFAULT_SECTION_BACKGROUND,
  SECTION_BAR_CONTENT,
  SECTION_BAR_GAP,
  SECTION_BAR_WIDTH,
  SECTION_LANE_WIDTH,
  SECTION_STYLE_BACKGROUND,
  SECTION_STYLE_BAR,
  SECTION_STYLE_LINE,
  SECTION_STYLE_MATLAB_ENHANCED,
  MAX_STALE_TIMEOUT_MS,
  SectionBarController,
  createAttachmentRanges,
  createBackgroundRanges,
  createEnhancedMatlabRanges,
  createSectionBarRenderOptions,
  createVisibleLines,
  createVisibleSectionLines,
  isMatlabScriptDocument
};
