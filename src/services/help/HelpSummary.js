'use strict';

const { matlabDisplayText } = require('../../utils/MatlabDisplayText');
const HELP_FALLBACK_BANNER = /^---\s+.+?\s+not found\.\s+Showing help for\s+.+?\s+instead\.\s+---$/iu;

function extractHelpSummary (help, name) {
  const rawLines = matlabDisplayText(help).split(/\r?\n/u);
  const lines = rawLines.map(line => line.trim());
  const firstIndex = lines.findIndex(line => line && !HELP_FALLBACK_BANNER.test(line));
  const first = lines[firstIndex];
  if (!first || /^(?:\S+\s+is not found|no help|\S+\s+not found)/iu.test(first)) return undefined;
  const separator = first.indexOf(' - ');
  const title = separator === -1 ? '' : first.slice(0, separator).toLowerCase();
  const introduction = title === name.toLowerCase() || title === name.split('.').at(-1).toLowerCase()
    ? first.slice(separator + 3).trim() : first;
  const names = [name, name.split('.').at(-1)].map(value => value.toLowerCase());
  const signatures = [];
  let inSyntax = false;
  for (const line of lines) {
    if (/^(?:Syntax|语法)\s*:?$/iu.test(line)) { inSyntax = true; continue; }
    if (/^(?:Description|描述|Input Arguments|输入参数|Examples|示例|See also)\b/iu.test(line)) inSyntax = false;
    const call = /^(?:function\s+)?(?:(?:\[[\w\s,~]+\]|[a-z]\w*)\s*=\s*)?([a-z][\w.]*)\s*(\(.*\))?/iu.exec(line);
    if (!call || !names.includes(call[1].toLowerCase())) continue;
    // Bare names are valid only in an explicit syntax section, not in prose titles.
    if (!call[2] && (!inSyntax || line.slice(call[0].length).trim())) continue;
    const signature = call[0].trim().replace(/^function\s+/iu, '');
    if (!signatures.includes(signature)) signatures.push(signature);
  }
  const details = rawLines.slice(firstIndex + 1)
    .filter(line => line.trim() !== introduction && line.trim() !== first)
    .join('\n').trim();
  return { introduction, syntax: signatures.length ? signatures.join('\n') : undefined, details };
}

function formatHelpSummary (vscode, summary) {
  const text = new vscode.MarkdownString();
  text.appendText(summary.introduction);
  if (summary.syntax) text.appendCodeblock(summary.syntax, 'matlab');
  return text;
}

function formatCompletionHelp (vscode, summary, inlineIntroduction) {
  const text = new vscode.MarkdownString();
  if (!inlineIntroduction) text.appendText(summary.introduction);
  if (summary.syntax) text.appendCodeblock(summary.syntax, 'matlab');
  const signatures = new Set(summary.syntax?.split('\n') ?? []);
  const details = summary.details?.split('\n').filter(line =>
    !signatures.has(line.trim()) && !(signatures.size && /^(?:Syntax|语法)\s*:?$/iu.test(line.trim()))
  ).join('\n').trim();
  if (details) {
    if (!inlineIntroduction || summary.syntax) text.appendMarkdown('\n\n');
    text.appendText(details);
  }
  return text;
}

function createHelpSummaryReader (adapter) {
  const pending = new Map();
  return async function readSummary (target, token, { method = false } = {}) {
    const name = typeof target === 'string' ? target : target.topic;
    const helpFile = typeof target === 'object' ? target.helpFile : undefined;
    method = typeof target === 'object' ? target.method : method;
    if (token?.isCancellationRequested) return undefined;
    const key = JSON.stringify([helpFile, name, method, target.workspace]);
    let request = pending.get(key);
    if (!request) {
      request = Promise.resolve().then(() => adapter.getHelpText(helpFile ?? name, { preview: true, method: !helpFile && method }))
        .then(text => extractHelpSummary(text, name)).catch(() => undefined)
        .finally(() => pending.delete(key));
      pending.set(key, request);
    }
    const summary = await request;
    return token?.isCancellationRequested ? undefined : summary;
  };
}

module.exports = { createHelpSummaryReader, formatHelpSummary, formatCompletionHelp };
