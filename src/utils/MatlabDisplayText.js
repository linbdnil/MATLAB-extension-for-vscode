'use strict';

const ENTITIES = require('./HtmlEntities');
const HTML_TAGS = new Set(('a abbr acronym address area article aside audio b base bdi bdo big blockquote body br button canvas caption center cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav nobr noframes noscript object ol optgroup option output p param picture pre progress q rp rt ruby s samp script search section select slot small source span strike strong style sub summary sup table tbody td template textarea tfoot th thead time title tr track tt u ul var video wbr').split(' '));
const BLOCK_ENDS = new Set(['address', 'article', 'aside', 'blockquote', 'dd', 'div', 'dl', 'dt', 'figcaption', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tr', 'ul']);
const TAG = /^<\/?([a-z][\w:-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/iu;

// Convert MATLAB display markup to plain text without rendering HTML or links.
// Quoted MATLAB string/char values and non-HTML sentinels (e.g. <missing>) are data.
function matlabDisplayText (value) {
  let output = '';
  let quote;
  for (let i = 0; i < value.length;) {
    const character = value[i];
    if (quote) {
      output += character;
      i++;
      if (character === quote) {
        if (value[i] === quote) { output += value[i++]; } else quote = undefined;
      } else if (character === '\n' || character === '\r') quote = undefined;
      continue;
    }
    if ((character === '"' || character === "'") && (i === 0 || /[\s=([{,:]/u.test(value[i - 1]))) {
      const end = value.indexOf(character, i + 1);
      if (end !== -1 && !/[\r\n]/u.test(value.slice(i + 1, end))) quote = character;
      output += character;
      i++;
      continue;
    }
    if (character === '\x1b') {
      const control = /^(?:\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))/u.exec(value.slice(i));
      if (control) { i += control[0].length; continue; }
    }
    if (character === '<') {
      if (value.startsWith('<!--', i)) {
        const end = value.indexOf('-->', i + 4);
        if (end !== -1) { i = end + 3; continue; }
      }
      const tag = TAG.exec(value.slice(i));
      if (tag && HTML_TAGS.has(tag[1].toLowerCase())) {
        const name = tag[1].toLowerCase();
        const closing = tag[0].startsWith('</');
        i += tag[0].length;
        if (!closing && ['script', 'style', 'head'].includes(name)) {
          const end = new RegExp('</' + name + '\\s*>', 'iu').exec(value.slice(i));
          if (end) { i += end.index + end[0].length; continue; }
        }
        if (name === 'br' || name === 'hr' || (closing && BLOCK_ENDS.has(name))) {
          if (name === 'br' || (!output.endsWith('\n') && value[i] !== '\n')) output = output.replace(/\t$/u, '') + '\n';
        } else if (closing && (name === 'td' || name === 'th')) output += '\t';
        continue;
      }
    }
    if (character === '&') {
      const entity = /^&(#x[\da-f]+|#\d+|[a-z][\da-z]+);/iu.exec(value.slice(i));
      if (entity) {
        const token = entity[1];
        let decoded;
        if (token.startsWith('#')) {
          const hex = token[1].toLowerCase() === 'x';
          const point = Number.parseInt(token.slice(hex ? 2 : 1), hex ? 16 : 10);
          if (point > 0 && point <= 0x10FFFF && !(point >= 0xD800 && point <= 0xDFFF)) decoded = String.fromCodePoint(point);
        } else decoded = Object.hasOwn(ENTITIES, token) ? ENTITIES[token] : undefined;
        if (decoded !== undefined) {
          output += decoded.replaceAll('\u00a0', ' ');
          i += entity[0].length;
          continue;
        }
      }
    }
    output += character;
    i++;
  }
  return output;
}

module.exports = { matlabDisplayText };
