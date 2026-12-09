'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { options, select } = require(require('node:path').resolve(__dirname, '../../../scripts/LaunchMATLABLanguageServer.cjs'));

const id = '11111111-aaaa-4444-aaaa-111111111111';
test('select exactly one explicit selector and reject LS passthrough', () => {
  assert.equal(options(['--sessionId='+id]).sessionId,id);
  assert.equal(options(['--sessionName=My Session']).sessionName,'My Session');
  for(const args of [[],['--sessionId=bad'],['--sessionName= '],['--sessionName=x','--sessionName=y'],['--sessionId='+id,'--sessionName=x'],['--sessionName=x','--matlabUrl=x']]) {
    assert.throws(() => options(args), /Usage/);
  }
});

test('resolve UUID using Discovery and match names exactly', async () => {
  const expected = { id, name: 'My Session' };
  const discovery = {
    findMatlabSession: async (root, selected) => { assert.equal(root,'fixture'); return selected === id ? expected : undefined; },
    discoverMatlabSessions: async () => [expected]
  };
  assert.equal(await select({ sessionId:id }, 'fixture', discovery),expected);
  assert.equal(await select({ sessionName:'My Session' }, 'fixture', discovery),expected);
  assert.equal(await select({ sessionName:'my session' }, 'fixture', discovery),undefined);
  assert.equal(await select({ sessionId:'missing' }, 'fixture', discovery),undefined);
  await assert.rejects(select({ sessionName:'My Session' },'fixture',{ discoverMatlabSessions:async()=>[expected,{...expected,id:'another'}] }), /Multiple/);
  await assert.rejects(select({ sessionId:id },'fixture',{ findMatlabSession:async()=>{ throw Error('private path'); } }), /^Error: Could not verify/);
});
