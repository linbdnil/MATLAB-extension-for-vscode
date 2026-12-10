'use strict';

const { once } = require('node:events');
const { appendFileSync } = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const { parseArgs } = require('node:util');
const dap = require('@vscode/debugadapter');

const host = '127.0.0.1';
const fixture = path.join(__dirname, 'workspace', 'fixture.m');

class MockSession extends dap.DebugSession {
    constructor(socket, { session, threadId, stop, sourceFile = fixture, continueProbe }, log) {
        super();
        this.setRunAsServer(true);
        this.socket = socket;
        this.threadId = threadId;
        this.stopMode = stop;
        this.continueProbe = continueProbe;
        this.session = session;
        this.execution = 0;
        this.state = 'configuring';
        this.breakpointIds = true;
        this.log = log;
        this.source = new dap.Source(path.basename(sourceFile), sourceFile);
        this.onDidSendMessage(message => this.record({ direction: 'mock → client', message }));
        this.on('error', event => this.record({ action: 'protocol error', detail: event.body }));
        this.start(socket, socket);
    }

    record(entry) {
        this.log({ session: this.session, execution: this.execution, ...entry });
    }

    handleMessage(message) {
        this.record({ direction: 'client → mock', message });
        super.handleMessage(message);
    }

    initializeRequest(response) {
        const canTerminate = this.stopMode === 'terminate';
        response.body = {
            supportsConfigurationDoneRequest: true,
            supportsConditionalBreakpoints: true,
            supportsTerminateRequest: canTerminate,
            supportTerminateDebuggee: canTerminate
        };
        this.sendResponse(response);
    }

    attachRequest(response, args) {
        this.breakpointIds = args?.breakpointIds !== false;
        this.sendResponse(response);
        this.sendEvent(new dap.InitializedEvent());
    }

    configurationDoneRequest(response) {
        this.state = 'idle';
        this.sendResponse(response);
        this.record({ action: 'ready', threadId: this.threadId, stopMode: this.stopMode });
    }

    setBreakPointsRequest(response, args) {
        const sourcePath = args.source.path;
        const isFixture = sourcePath && path.relative(this.source.path, sourcePath) === '';
        response.body = {
            breakpoints: (args.breakpoints ?? []).map(({ line }) => {
                const verified = Boolean(isFixture && (line === 3 || line === 9));
                return {
                    verified,
                    line,
                    source: args.source,
                    ...(!verified && { message: 'Mock executable lines are 3 and 9 in fixture.m.' }),
                    ...(this.breakpointIds && isFixture && { id: line })
                };
            })
        };
        this.sendResponse(response);
    }

    threadsRequest(response) {
        response.body = { threads: [new dap.Thread(this.threadId, 'MATLAB mock')] };
        this.sendResponse(response);
    }

    stackTraceRequest(response, args) {
        const frames = [];
        if (this.state === 'stopped' && args.threadId === this.threadId) {
            if (this.continueProbe === undefined || this.atNextBreakpoint) {
                frames.push(new dap.StackFrame(2, 'worker', this.source, 9, 1));
            }
            frames.push(new dap.StackFrame(1, 'fixture', this.source, 3, 1));
        }
        const start = args.startFrame ?? 0;
        response.body = {
            stackFrames: args.levels ? frames.slice(start, start + args.levels) : frames.slice(start),
            totalFrames: frames.length
        };
        this.sendResponse(response);
    }

    scopesRequest(response, args) {
        const isFrame = this.state === 'stopped' && [1, 2].includes(args.frameId);
        response.body = { scopes: isFrame ? [new dap.Scope('Locals', args.frameId, false)] : [] };
        this.sendResponse(response);
    }

    variablesRequest(response, args) {
        const frame = args.variablesReference;
        const isFrame = this.state === 'stopped' && [1, 2].includes(frame);
        response.body = {
            variables: isFrame
                ? [
                    new dap.Variable('localValue', frame === 2 ? '22' : '11'),
                    new dap.Variable('mockExecution', String(this.execution))
                ]
                : []
        };
        this.sendResponse(response);
    }

    continueRequest(response) {
        const probe = this.continueProbe !== undefined;
        if (probe) this.resume();
        if (this.continueProbe === 'coalesced') {
            // Release the response and stopped frames together, without yielding to the client.
            this.socket.cork();
            try {
                this.sendContinueResponse(response);
            } finally {
                this.socket.uncork();
            }
        } else {
            this.sendContinueResponse(response);
        }
    }

    sendContinueResponse(response) {
        response.body = { allThreadsContinued: true };
        this.sendResponse(response);
        if (this.continueProbe === undefined) {
            this.resume();
        } else if (this.state === 'running' && !this.atNextBreakpoint && this.execution > 0) {
            const execution = this.execution;
            const hitNext = () => {
                if (this.socket.destroyed || this.state !== 'running' || this.execution !== execution ||
                    this.atNextBreakpoint) return;
                this.atNextBreakpoint = true;
                this.stopAtBreakpoint();
            };
            if (this.continueProbe === 'delayed') setTimeout(hitNext, 500).unref();
            else hitNext();
        }
    }

    terminateRequest(response) {
        this.sendResponse(response);
        this.endSession();
        this.closeSocket('terminate');
    }

    disconnectRequest(response) {
        this.sendResponse(response);
        this.state = 'ended';
        this.closeSocket('disconnect');
    }

    closeSocket(request) {
        this.record({ action: 'mock closing socket', request });
        this.socket.end();
    }

    beginExecution() {
        if (this.state !== 'idle') return false;
        this.execution += 1;
        this.atNextBreakpoint = false;
        return this.stopAtBreakpoint();
    }

    stopAtBreakpoint() {
        this.state = 'stopped';
        const stopped = new dap.StoppedEvent('breakpoint', this.threadId);
        stopped.body.allThreadsStopped = true;
        this.sendEvent(stopped);
        return true;
    }

    resume() {
        if (this.state !== 'stopped') return false;
        this.state = 'running';
        this.sendEvent(new dap.ContinuedEvent(this.threadId, true));
        return true;
    }

    finishExecution(emitExited) {
        if (this.state !== 'running') return false;
        this.state = 'idle';
        if (emitExited) {
            this.sendEvent(new dap.ExitedEvent(0));
        } else {
            // Execution and DAP session are distinct. This mock run finished within its session.
            this.sendEvent(new dap.OutputEvent(`Mock execution ${this.execution} finished.\n`, 'console'));
        }
        return true;
    }

    endSession() {
        if (this.state === 'ended') return false;
        this.state = 'ended';
        this.sendEvent(new dap.TerminatedEvent());
        return true;
    }
}

function createMockServer(options, log) {
    let active;
    let lastSession = 0;
    const server = net.createServer(socket => {
        if (active) {
            log({ action: 'rejected connection', detail: 'A DAP client is already connected.' });
            socket.destroy();
            return;
        }
        const session = ++lastSession;
        log({ session, action: 'connected', peer: `${socket.remoteAddress}:${socket.remotePort}` });
        const client = new MockSession(socket, { ...options, session }, log);
        active = client;
        const release = () => {
            if (active === client) active = undefined;
        };
        socket.once('end', () => client.record({ action: 'peer sent EOF' }));
        socket.once('finish', () => {
            release();
            socket.destroy();
        });
        socket.once('close', hadError => {
            release();
            client.record({ action: 'closed', hadError });
        });
    });

    const actions = {
        run: session => session.beginExecution(),
        hit: session => session.state === 'running' && session.stopAtBreakpoint(),
        resume: session => session.resume(),
        finish: session => session.finishExecution(false),
        exited: session => session.finishExecution(true),
        terminated: session => session.endSession()
    };

    return {
        server,
        command(name) {
            const [command, reason, id, line, verified] = name.split(/\s+/);
            if (command === 'mark') {
                log({ session: active?.session, action: 'mark', label: name.slice(5) });
                return true;
            }
            if (command === 'bp-event' && active && ['new', 'changed', 'removed'].includes(reason) &&
                /^\d+$/.test(id) && /^\d+$/.test(line) && ['true', 'false'].includes(verified)) {
                const breakpoint = { id: Number(id), line: Number(line), verified: verified === 'true', source: active.source };
                active.sendEvent(new dap.BreakpointEvent(reason, breakpoint));
                return true;
            }
            if (!Object.hasOwn(actions, name)) return false;
            const accepted = Boolean(active && actions[name](active));
            log({ session: active?.session, execution: active?.execution, action: name, accepted });
            return accepted;
        },
        close() {
            active?.socket.destroy();
            server.close();
        }
    };
}

async function main() {
    const { values } = parseArgs({
        options: {
            port: { type: 'string', default: '47150' },
            fixture: { type: 'string', default: fixture },
            thread: { type: 'string', default: '0' },
            'continue-probe': { type: 'string' },
            stop: { type: 'string', default: 'terminate' }
        }
    });
    const port = Number(values.port);
    const threadId = Number(values.thread);
    const continueProbe = values['continue-probe'];
    if (continueProbe !== undefined && !['immediate', 'delayed', 'coalesced'].includes(continueProbe)) {
        throw new Error('Use --continue-probe=immediate, delayed, or coalesced.');
    }
    if (!/^\d+$/.test(values.port) || !Number.isInteger(port) || port < 1 || port > 65535 ||
        !['0', '1'].includes(values.thread) || !['terminate', 'disconnect'].includes(values.stop)) {
        throw new Error('Use --port=1..65535, --thread=0|1, and --stop=terminate|disconnect.');
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const trace = path.join(__dirname, `dap-trace-${stamp}-${process.pid}.jsonl`);
    const log = entry => {
        appendFileSync(trace, JSON.stringify({ time: new Date().toISOString(), pid: process.pid, ...entry }) + '\n');
        if (entry.action) {
            const outcome = entry.accepted === undefined ? '' : entry.accepted ? ' accepted' : ' ignored';
            console.log(`[session ${entry.session ?? '-'}] ${entry.action}${outcome}`);
        }
    };
    const mock = createMockServer({ threadId, stop: values.stop, sourceFile: path.resolve(values.fixture), continueProbe }, log);
    mock.server.listen(port, host);
    await once(mock.server, 'listening');
    log({ action: 'listening', host, port, threadId, stopMode: values.stop, continueProbe });
    console.log(`Mock PID ${process.pid} on ${host}:${port}\nTrace: ${trace}`);
    console.log('Commands: run, hit, resume, finish, exited, terminated, mark LABEL, bp-event REASON ID LINE true|false. Ctrl+C stops the server.');
    const input = readline.createInterface({ input: process.stdin });
    input.on('line', line => mock.command(line.trim()));
    input.once('close', () => mock.close());
    process.once('SIGINT', () => input.close());
}

if (require.main === module) {
    main().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { createMockServer };
