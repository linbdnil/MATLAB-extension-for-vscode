'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { matlabDisplayText } = require('../../utils/MatlabDisplayText');

test('converts MATLAB table labels and links while preserving alignment and quoted cell data', () => {
  const input = `T: 2×2 <a href="matlab:helpPopup('table')" class="headerDataType">table</a> =

      <strong>Value</strong>         <strong>Note</strong>
    <strong>_________</strong>    <strong>___________</strong>

    "<strong>literal</strong>"    <missing>
    "A&B < 3"    "<missing>"`;
  assert.equal(matlabDisplayText(input), `T: 2×2 table =

      Value         Note
    _________    ___________

    "<strong>literal</strong>"    <missing>
    "A&B < 3"    "<missing>"`);
});

test('handles nested HTML and quoted greater-than attributes without a per-type rule', () => {
  assert.equal(matlabDisplayText('<span title="x > 1"><font color="red"><b>A</b> <i>B</i></font></span>'), 'A B');
  assert.equal(matlabDisplayText("<a href='matlab:openvar(\"T\")'><code>T</code></a>"), 'T');
  assert.equal(matlabDisplayText('<DIV>A<br>B</DIV><p>C</p>'), 'A\nB\nC\n');
  assert.equal(matlabDisplayText('<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>'), 'A\tB\n1\t2\n');
});

test('decodes HTML5 named and numeric entities once without converting encoded text into markup', () => {
  assert.equal(matlabDisplayText('&lt;strong&gt;A&amp;B&lt;/strong&gt;&nbsp;&#215;&#x3BC;&NotEqualTilde;'), '<strong>A&B</strong> ×μ≂̸');
  assert.equal(matlabDisplayText('&unknown; &#x110000; &#0; &amp;lt;'), '&unknown; &#x110000; &#0; &lt;');
});

test('preserves MATLAB sentinels, comparisons, string/char contents and whitespace', () => {
  const text = `  <missing>  <undefined>  <1×2 double>\n  x < y && y > z\n  '<b>abc</b>'  "a &amp; b"  'it''s <strong>data</strong>'`;
  assert.equal(matlabDisplayText(text), text);
  assert.equal(matlabDisplayText('value: <a href="broken">tail'), 'value: tail');
  assert.equal(matlabDisplayText('a < broken'), 'a < broken');
});

test('removes terminal styling, HTML comments and style/script payloads', () => {
  assert.equal(matlabDisplayText('\x1b[31mred\x1b[0m <!--comment--><style>b{}</style><script>bad()</script>text'), 'red text');
});
