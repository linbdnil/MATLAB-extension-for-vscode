'use strict';

const { getNameAtPosition } = require('../EditorTarget');

function createSymbolApi (vscode, resolver) {
  return Object.freeze({
    apiVersion: 1,
    async resolveSymbol (input, token) {
      const fail = reason => ({ apiVersion: 1, resolved: false, kind: 'unresolved', reason });
      if (!vscode.workspace.isTrusted) return fail('workspace-untrusted');
      const position = input?.position;
      if (!input || typeof input.uri !== 'string' || !position ||
          !Number.isSafeInteger(position.line) || position.line < 0 ||
          !Number.isSafeInteger(position.character) || position.character < 0 ||
          (input.documentVersion !== undefined && !Number.isSafeInteger(input.documentVersion))) {
        return fail('invalid-request');
      }
      if (token?.isCancellationRequested) return fail('cancelled');
      let document;
      try {
        const uri = vscode.Uri.parse(input.uri, true);
        if (!['file', 'untitled', 'vscode-remote'].includes(uri.scheme)) return fail('unsupported-uri');
        // openTextDocument reuses existing buffers, including unsaved edits, without revealing a tab.
        document = await vscode.workspace.openTextDocument(uri);
      } catch { return fail('document-unavailable'); }
      if (document.languageId !== 'matlab') return fail('not-matlab');
      if (position.line >= document.lineCount || position.character > document.lineAt(position.line).text.length) {
        return fail('invalid-position');
      }
      if (input.documentVersion !== undefined && input.documentVersion !== document.version) return fail('stale-document');
      const name = getNameAtPosition(document.lineAt(position.line).text, position.character);
      if (!name) return fail('no-symbol-at-position');
      const request = resolver.capture(document, position, name, { preview: true });
      const target = await resolver.resolve(request, token);
      if (resolver.stale(request, token)) return fail(token?.isCancellationRequested ? 'cancelled' : 'stale-request');
      const result = { apiVersion: 1, resolved: target.kind !== 'unresolved', kind: target.kind, name,
        context: { uri: document.uri.toString(), position: request.position, documentVersion: request.version } };
      // Explicit allowlist: never expose workspace values or internal VS Code objects.
      for (const key of ['file', 'range', 'source', 'reason', 'workspace', 'helpFile', 'sourceUnavailable', 'definingClass', 'receiverClass']) {
        if (target[key] !== undefined) result[key] = target[key];
      }
      if (target.topic) result.helpTopic = target.topic;
      if (['function', 'method', 'class'].includes(target.kind) && target.topic) result.qualifiedName = target.topic;
      return result;
    }
  });
}

module.exports = { createSymbolApi };
