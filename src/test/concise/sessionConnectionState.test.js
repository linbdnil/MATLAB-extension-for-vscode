'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { formatSessionDetails, isSameSession, sessionMetadata, SessionConnectionState } = require('../../services/matlab/SessionConnectionState');

const desktop = {
  id: '4113e3be-7818-4886-aef7-5cc1ff579af2',
  pid: 13508,
  startedAt: '2026-12-09T01:02:03.1234567Z',
  name: 'External Desktop',
  release: 'R2026b',
  desktop: true,
  ownership: 'independent',
  endpoint: 'https://localhost:2222/messageservice/async',
  certificatePath: 'private-certificate-path',
  apiKeyPath: 'private-credential-path'
};

const headless = { ...desktop, id: '03119687-38fd-4d3e-9d52-40ac55c63fab', pid: 13509, desktop: false };

test('retained registered target becomes active only after a successful attach', () => {
  const state = new SessionConnectionState();
  state.resetServer(desktop);
  state.updateStatus('connected');
  assert.equal(state.activeSession, undefined);
  state.updateStatus('connecting');
  assert.equal(state.connectingTarget.pid, desktop.pid);
  assert.equal(state.activeSession, undefined);
  state.updateStatus('connected');
  assert.equal(state.type, 'Persistent');
  assert.ok(isSameSession(state.activeSession, desktop));
  state.updateStatus('disconnected');
  assert.equal(state.status, 'disconnected');
  assert.equal(state.activeSession, undefined);
  state.updateStatus('connecting');
  state.updateStatus('connected');
  assert.ok(isSameSession(state.activeSession, desktop));
});

test('new persistent launch survives duplicate connecting notifications and replaces a retained target', () => {
  const state = new SessionConnectionState();
  state.resetServer(desktop);
  state.requestNewSession();
  state.updateStatus('connecting');
  const attempt = state.beginPersistentLaunch();
  assert.equal(state.beginPersistentLaunch(), undefined);
  assert.equal(state.completePersistentLaunch(attempt, headless), true);
  assert.equal(state.completePersistentLaunch(attempt, desktop), false);
  assert.equal(state.activeSession, undefined);
  state.updateStatus('connecting');
  state.updateStatus('connected');
  assert.equal(state.type, 'Persistent');
  assert.ok(isSameSession(state.activeSession, headless));
  state.updateStatus('disconnected');
  state.updateStatus('connecting');
  state.updateStatus('connected');
  assert.equal(state.activeSession, undefined);
  assert.equal(state.type, 'Temporary');
});

test('a failed attempt or LS restart invalidates old launcher results and connection metadata', () => {
  const state = new SessionConnectionState();
  state.updateStatus('connecting');
  const failed = state.beginPersistentLaunch();
  state.updateStatus('disconnected');
  state.updateStatus('connecting');
  assert.equal(state.completePersistentLaunch(failed, desktop), false);
  const oldServer = state.beginPersistentLaunch();
  state.release = 'R2025a';
  state.resetServer();
  assert.equal(state.release, undefined);
  assert.equal(state.status, 'disconnected');
  state.updateStatus('connected');
  assert.equal(state.activeSession, undefined);
  state.updateStatus('connecting');
  const newServer = state.beginPersistentLaunch();
  assert.notEqual(newServer, oldServer);
  assert.equal(state.completePersistentLaunch(oldServer, desktop), false);
  assert.equal(state.completePersistentLaunch(newServer, headless), true);
  state.updateStatus('connected');
  assert.ok(isSameSession(state.activeSession, headless));
});

test('known managed sessions are temporary and an unconfirmed reused-LS target stays unknown', () => {
  const state = new SessionConnectionState();
  state.updateStatus('connecting');
  state.updateStatus('connected');
  assert.equal(state.type, 'Temporary');
  assert.equal(state.activeSession, undefined);
  state.resetServer(desktop);
  state.requestNewSession();
  state.updateStatus('connecting');
  state.updateStatus('connected');
  assert.equal(state.activeSession, undefined);
  assert.equal(state.type, undefined);
});

test('matching requires all identity fields and presentation drops connection data', () => {
  const info = sessionMetadata({ ...desktop, name: 'External\nDesktop' });
  assert.ok(isSameSession(info, { ...desktop, name: 'Renamed' }));
  assert.equal(isSameSession(info, { ...desktop, id: headless.id }), false);
  assert.equal(isSameSession(info, { ...desktop, pid: headless.pid }), false);
  assert.equal(isSameSession(info, { ...desktop, startedAt: '2026-12-09T01:02:04.1234567Z' }), false);
  assert.equal(Object.hasOwn(info, 'apiKeyPath'), false);
  const details = formatSessionDetails(info);
  assert.match(details, /Session Name: External Desktop/);
  assert.match(details, /Launch Mode: Desktop/);
  assert.doesNotMatch(details, /private-|https:|apikey|certificate/i);
});
