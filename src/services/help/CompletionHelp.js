'use strict';

const { formatCompletionHelp } = require('./HelpSummary');

// Keeps the language server's candidates and resolves extra help on demand.
function createCompletionDecorator (vscode, readSummary, resolver, diagnostics) {
  const enabled = () => vscode.workspace.getConfiguration('matlabConciseOpen').get('help.showInCompletion', true);
  const trace = (event, details) => diagnostics.trace(event, details);
  const requests = new WeakMap();
  const addedDetails = new WeakSet();
  diagnostics.setStatus('Provider', { status: 'MATLAB language client completion help' });

  return function decorate (provider) {
    const replacement = {
      ...provider,
      async provideCompletionItems (document, position, token, context) {
        const version = document.version;
        const result = await provider.provideCompletionItems(document, position, token, context);
        if (document.version !== version) return result;
        if (token?.isCancellationRequested || !enabled()) return result;
        const prefix = document.lineAt(position.line).text.slice(0, position.character);
        const receiver = /(?:^|[^\w.])([a-z][\w]*(?:\.[a-z][\w]*)*)\.[\w]*$/iu.exec(prefix)?.[1];
        const items = Array.isArray(result) ? result : result?.items ?? [];
        if (receiver) {
          trace('Candidates', { receiver, count: items.length, items: items.slice(0, 30).flatMap(item => {
            const name = typeof item.label === 'string' ? item.label : item.label?.label;
            return /^[a-z][\w.]*$/iu.test(name ?? '') ? [{ name, kind: item.kind, documentation: !!item.documentation }] : [];
          }) });
        }
        const kind = vscode.CompletionItemKind;
        const typed = /[a-z][\w]*(?:\.[\w]*)*$/iu.exec(prefix)?.[0] ?? '';
        const offset = typed ? document.offsetAt?.(position) : undefined;
        for (const candidate of items) {
          if (candidate.documentation || ![kind.Method, kind.Function, kind.Class].includes(candidate.kind)) continue;
          const name = typeof candidate.label === 'string' ? candidate.label : candidate.label?.label;
          if (!/^[a-z][\w]*(?:\.[a-z][\w]*)*$/iu.test(name ?? '')) continue;
          const expression = receiver && !name.includes('.') ? receiver + '.' + name : name;
          const request = resolver.capture(document, position, expression, { completion: true });
          requests.set(candidate, { request, offset, typedLength: typed.length });
          if (candidate.detail && candidate.detail !== name) continue;
          if (candidate.kind === kind.Method && (receiver || name.includes('.'))) candidate.detail = 'MATLAB method';
          else if (candidate.kind === kind.Function) candidate.detail = 'MATLAB function';
          else if (candidate.kind === kind.Class) candidate.detail = 'MATLAB class';
          else continue;
          addedDetails.add(candidate);
        }
        return result;
      },
      async resolveCompletionItem (item, token) {
        const resolved = await provider.resolveCompletionItem?.(item, token) ?? item;
        trace('Resolve', { kind: resolved.kind, existingDocumentation: !!resolved.documentation, cancelled: !!token?.isCancellationRequested });
        if (!enabled() || token?.isCancellationRequested || resolved.documentation) return resolved;
        const name = typeof resolved.label === 'string' ? resolved.label : resolved.label?.label;
        if (!/^[a-z][\w]*(?:\.[a-z][\w]*)*$/iu.test(name ?? '')) return resolved;
        const candidate = requests.get(item);
        if (!candidate || resolver.stale(candidate.request, token)) return resolved;
        const { request, offset, typedLength } = candidate;
        const kind = vscode.CompletionItemKind;
        if (![kind.Method, kind.Function, kind.Class].includes(resolved.kind)) return resolved;
        if (offset !== undefined) {
          const text = request.document.getText();
          request.analysisText = text.slice(0, offset - typedLength) + request.name + text.slice(offset);
        }
        const target = await resolver.resolve(request, token);
        if (!target.topic || !['method', 'function', 'class'].includes(target.kind)) return resolved;
        const topic = target.topic;
        const summary = await readSummary(target, token);
        if (resolver.stale(request, token)) return resolved;
        trace('Summary', { topic, found: !!summary, cancelled: !!token?.isCancellationRequested });
        if (summary && !token?.isCancellationRequested && enabled()) {
          const inlineIntroduction = addedDetails.has(item) || resolved.detail === summary.introduction;
          if (addedDetails.has(item)) resolved.detail = summary.introduction;
          if (summary.syntax || summary.details || !inlineIntroduction) {
            resolved.documentation = formatCompletionHelp(vscode, summary, inlineIntroduction);
          }
          trace('Documentation attached', { topic });
        }
        return resolved;
      }
    };
    return replacement;
  };
}

module.exports = { createCompletionDecorator };
