'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const { test } = require('node:test');
const { DebugSession } = require('@vscode/debugadapter');
const { createMockServer } = require('./mock-dap.cjs');

const source = { path: path.join(__dirname, 'workspace', 'fixture.m') };

async function listen(t, options) {
    const records = [];
    const mock = createMockServer(options, record => records.push(record));
    mock.server.listen(0, '127.0.0.1');
    await once(mock.server, 'listening');
    t.after(() => mock.close());
    return { mock, records, port: mock.server.address().port };
}

class TestClient extends DebugSession {
    constructor(socket) {
        super();
        this.setRunAsServer(true);
        this.socket = socket;
        this.events = [];
        this.start(socket, socket);
    }

    handleMessage(message) {
        if (message.type === 'event') {
            this.events.push(message);
            this.emit('dap-event');
        }
        super.handleMessage(message);
    }

    async event(name, count = 1) {
        const signal = AbortSignal.timeout(2000);
        for (;;) {
            const event = this.events.filter(event => event.event === name)[count - 1];
            if (event) return event;
            await once(this, 'dap-event', { signal });
        }
    }

    async request(command, args) {
        const response = await new Promise(resolve => this.sendRequest(command, args, 1500, resolve));
        assert.equal(response.success, true, `${command}: ${response.message ?? 'request failed'}`);
        return response.body;
    }
}

async function connect(t, port) {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    t.after(() => socket.destroy());
    const client = new TestClient(socket);
    await once(socket, 'connect');
    return client;
}

async function configure(client, breakpointIds) {
    const capabilities = await client.request('initialize', { adapterID: 'MATLAB', pathFormat: 'path' });
    await client.request('attach', { breakpointIds });
    await client.event('initialized');
    const { breakpoints } = await client.request('setBreakpoints', {
        source, breakpoints: [{ line: 9 }, { line: 4 }]
    });
    assert.deepEqual(breakpoints.map(bp => bp.verified), [true, false]);
    assert.deepEqual(breakpoints.map(bp => bp.id), breakpointIds ? [9, 4] : [undefined, undefined]);
    await client.request('configurationDone');
    return capabilities;
}

for (const continueProbe of ['immediate', 'delayed', 'coalesced']) {
    test(`Continue probe sends the response before the second stop (${continueProbe})`, { timeout: 3000 }, async t => {
        const { mock, records, port } = await listen(t, { threadId: 0, stop: 'terminate', continueProbe });
        const client = await connect(t, port);
        await configure(client, true);
        assert.equal(mock.command('run'), true);
        await client.event('stopped');
        const first = await client.request('stackTrace', { threadId: 0 });
        assert.equal(first.stackFrames[0].line, 3);

        const started = performance.now();
        assert.equal((await client.request('continue', { threadId: 0 })).allThreadsContinued, true);
        const hit = await client.event('stopped', 2);
        if (continueProbe === 'delayed') assert.ok(performance.now() - started >= 490);
        const response = records.find(({ message }) => message?.type === 'response' && message.command === 'continue');
        assert.ok(response.message.seq < hit.seq);
        assert.equal(hit.body.threadId, 0);
        const second = await client.request('stackTrace', { threadId: 0 });
        assert.equal(second.stackFrames[0].line, 9);
    });
}

test('TCP session inspects two executions and separates natural end from Stop', { timeout: 7000 }, async t => {
    const { mock, records, port } = await listen(t, { threadId: 0, stop: 'terminate' });
    const client = await connect(t, port);
    assert.equal(mock.command('run'), false);
    assert.equal((await configure(client, true)).supportsTerminateRequest, true);
    const handshake = records.filter(record => record.message).slice(0, 9);
    assert.deepEqual(handshake.map(({ message: m }) => `${m.type}:${m.command ?? m.event}`), [
        'request:initialize', 'response:initialize', 'request:attach', 'response:attach',
        'event:initialized', 'request:setBreakpoints', 'response:setBreakpoints',
        'request:configurationDone', 'response:configurationDone'
    ]);
    assert.ok(handshake.every(({ direction, message }) => direction && message.seq > 0));
    for (const execution of [1, 2]) {
        assert.equal(mock.command('run'), true);
        assert.equal((await client.event('stopped', execution)).body.threadId, 0);
        const { threads } = await client.request('threads');
        assert.equal(threads[0].id, 0);
        const { stackFrames } = await client.request('stackTrace', { threadId: 0 });
        assert.deepEqual(stackFrames.map(frame => frame.line), [9, 3]);
        for (const frame of stackFrames) {
            const { scopes } = await client.request('scopes', { frameId: frame.id });
            const { variables } = await client.request('variables', { variablesReference: scopes[0].variablesReference });
            assert.deepEqual(variables.map(v => v.value), [frame.id === 2 ? '22' : '11', String(execution)]);
        }
        await client.request('continue', { threadId: 0 });
        assert.equal((await client.event('continued', execution)).body.threadId, 0);
        assert.equal(mock.command(execution === 1 ? 'finish' : 'exited'), true);
        await client.event(execution === 1 ? 'output' : 'exited');
    }
    assert.equal(mock.command('terminated'), true);
    await client.event('terminated');
    const closed = once(client.socket, 'close');
    await client.request('disconnect', { restart: false, terminateDebuggee: false });
    await closed;
    assert.equal(client.events.filter(event => event.event === 'terminated').length, 1);
    assert.equal(records.filter(({ message }) => message?.type === 'request' && message.command === 'attach').length, 1);
    assert.deepEqual(records.filter(({ message }) => message?.event === 'stopped')
        .map(({ session, execution }) => [session, execution]), [[1, 1], [1, 2]]);

    const next = await connect(t, port);
    await configure(next, true);
    const nextClosed = once(next.socket, 'close');
    await next.request('terminate', { restart: false });
    await next.event('terminated');
    await nextClosed;
});

test('TCP session omits breakpoint IDs and accepts disconnect with thread 1', { timeout: 5000 }, async t => {
    const { mock, port } = await listen(t, { threadId: 1, stop: 'disconnect' });
    const client = await connect(t, port);
    assert.equal((await configure(client, false)).supportsTerminateRequest, false);
    assert.equal(mock.command('run'), true);
    assert.equal((await client.event('stopped')).body.threadId, 1);
    assert.equal((await client.request('threads')).threads[0].id, 1);
    const closed = once(client.socket, 'close');
    await client.request('disconnect', { terminateDebuggee: true });
    await closed;
    assert.equal(client.events.some(event => event.event === 'terminated'), false);
});
