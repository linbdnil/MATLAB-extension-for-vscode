'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const textmate = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

const root = path.resolve(__dirname, '../../..');
const manifest = require('../../../package.json');
const themePath = path.resolve(root, manifest.contributes.themes[0].path);
const theme = JSON.parse(fs.readFileSync(themePath, 'utf8'));
const base = JSON.parse(fs.readFileSync(path.resolve(path.dirname(themePath), theme.include), 'utf8'));
const grammars = manifest.contributes.grammars;

test('contributes one MATLAB grammar injection and MATLAB-scoped palette overrides', () => {
  assert.equal(manifest.displayName, 'MATLAB Concise');
  assert.equal(manifest.contributes.themes[0].label, 'MATLAB Concise');
  assert.deepEqual(grammars.filter(grammar => grammar.injectTo).map(grammar => grammar.injectTo), [['source.matlab']]);
  assert.ok(theme.tokenColors.flatMap(rule => rule.scope).every(scope => scope.startsWith('source.matlab ')));
  assert.ok(Object.keys(theme.semanticTokenColors).every(selector => selector.endsWith(':matlab')));
  assert.equal(theme.colors['activityBar.background'], '#dcdcdd');
  assert.ok(base.tokenColors.length > 0);
});

async function createRegistry (colors, inject) {
  const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
  await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
  const lexicalSamples = new Set(['source.ruby', 'source.php', 'source.powershell', 'source.python']);
  return new textmate.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: patterns => new oniguruma.OnigScanner(patterns),
      createOnigString: value => new oniguruma.OnigString(value)
    }),
    theme: { settings: colors },
    async loadGrammar (scope) {
      const entry = grammars.find(grammar => grammar.scopeName === scope);
      if (entry) {
        const file = path.resolve(root, entry.path);
        return textmate.parseRawGrammar(fs.readFileSync(file, 'utf8'), file);
      }
      if (lexicalSamples.has(scope)) {
        return { scopeName: scope, patterns: [
          { match: 'if', name: `keyword.control.${scope.slice(7)}` },
          { match: 'and', name: `keyword.operator.logical.${scope.slice(7)}` },
          { match: '123', name: `constant.numeric.${scope.slice(7)}` },
          { match: '"[^\"]*"', name: `string.quoted.double.${scope.slice(7)}` }
        ] };
      }
      return null;
    },
    getInjections: scope => inject ? grammars.filter(grammar => grammar.injectTo?.includes(scope)).map(grammar => grammar.scopeName) : []
  });
}

function colorAt (registry, grammar, line, value) {
  const offset = line.indexOf(value);
  assert.ok(offset >= 0);
  const tokens = grammar.tokenizeLine2(line, textmate.INITIAL).tokens;
  let index = 0;
  while (index + 2 < tokens.length && tokens[index + 2] <= offset) index += 2;
  return registry.getColorMap()[(tokens[index + 1] >>> 15) & 0x1ff].toLowerCase();
}

test('colors MATLAB code and retains all three MATLAB injection rules', async () => {
  const registry = await createRegistry([...base.tokenColors, ...theme.tokenColors], true);
  try {
    const grammar = await registry.loadGrammar('source.matlab');
    const calls = [
      ['obj.method();', 'method', 'entity.name.function.member.matlab'],
      ['clearvars -except name', 'clearvars', 'entity.name.function.command.matlab'],
      ['clc;', 'clc', 'entity.name.function.standalone.matlab']
    ];
    for (const [line, word, expectedScope] of calls) {
      const actual = grammar.tokenizeLine(line, textmate.INITIAL).tokens.find(token => token.startIndex === line.indexOf(word));
      assert.ok(actual?.scopes.includes(expectedScope), line);
      assert.equal(colorAt(registry, grammar, line, word), '#5b79e3');
    }
    assert.equal(colorAt(registry, grammar, 'if ready', 'if'), '#a449ab');
    assert.equal(colorAt(registry, grammar, 'x = 2 + 3;', '2'), '#986e14');
    assert.equal(colorAt(registry, grammar, 'x = 2 + 3;', '+'), '#242529');
    assert.equal(colorAt(registry, grammar, '% comment', 'comment'), '#a2a3a7');
  } finally { registry.dispose(); }
});

test('retains inherited Light+ colors and scopes outside MATLAB', async () => {
  const inherited = await createRegistry(base.tokenColors, false);
  const integrated = await createRegistry([...base.tokenColors, ...theme.tokenColors], true);
  try {
    for (const scope of ['source.ruby', 'source.php', 'source.powershell', 'source.python']) {
      const stockGrammar = await inherited.loadGrammar(scope);
      const bundledGrammar = await integrated.loadGrammar(scope);
      const line = 'if and 123 "hello"';
      assert.deepEqual(bundledGrammar.tokenizeLine(line).tokens, stockGrammar.tokenizeLine(line).tokens);
      for (const token of ['if', 'and', '123', '"hello"']) {
        assert.equal(colorAt(integrated, bundledGrammar, line, token), colorAt(inherited, stockGrammar, line, token), `${scope} ${token}`);
      }
    }
  } finally {
    inherited.dispose();
    integrated.dispose();
  }
});
