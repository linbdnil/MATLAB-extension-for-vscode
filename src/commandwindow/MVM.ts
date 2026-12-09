// Copyright 2024-2026 The MathWorks, Inc.

import { Notifier } from './MultiClientNotifier'
import { TextEvent, FEvalResponse, EvalResponse, MVMError, BreakpointResponse, Capability, PromptState } from './MVMInterface'
import Notification from '../notifications/Notifications'
import EventedService from '../services/EventedService'
import { createResolvablePromise, ResolvablePromise } from '../utils/ResolvablePromise'

/**
 * The current state of MATLAB
 */
export enum MatlabMVMConnectionState {
    DISCONNECTED = 'disconnected',
    CONNECTED = 'connected'
}

interface MatlabStateUpdate {
    state: string
    release: string | null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MatlabData = any;

enum Events {
    clc = 'clc',
    output = 'output',
    promptChange = 'promptChange',
    stateChanged = 'stateChanged',
    inputPrompt = 'inputPrompt',
    debuggingStateChanged = 'debuggingStateChanged'
}

/**
 * A clientside implementation of MATLAB
 */
export class MVM extends EventedService {
    static Events = Events;

    private _requestMap: {[requestId: string]: {promise: ResolvablePromise<unknown>, isUserEval: boolean, kind?: 'eval'}} = {}
    private _pendingUserEvals: number;

    private _currentState: MatlabMVMConnectionState = MatlabMVMConnectionState.DISCONNECTED;
    private _currentRelease: string | null = null;

    private _currentReadyPromise: ResolvablePromise<void>;

    private _isCurrentlyDebugging = false;

    constructor (private readonly _notifier: Notifier, private readonly _sessionTrace?: (message: string) => void) {
        super();

        // Set up notification handlers
        this.own(
            this._notifier.onNotification(Notification.MVMEvalComplete, this._handleEvalResponse.bind(this)),
            this._notifier.onNotification(Notification.MVMFevalComplete, this._handleFevalResponse.bind(this)),
            this._notifier.onNotification(Notification.MVMSetBreakpointComplete, this._handleBreakpointResponse.bind(this)),
            this._notifier.onNotification(Notification.MVMClearBreakpointComplete, this._handleBreakpointResponse.bind(this)),
            this._notifier.onNotification(Notification.MVMStateChange, this._handleMatlabStateChange.bind(this)),
            this._notifier.onNotification(Notification.MVMText, (data: TextEvent) => this.emit(Events.output, data)),
            this._notifier.onNotification(Notification.MVMClc, () => this.emit(Events.clc)),
            this._notifier.onNotification(Notification.MVMPromptChange, ({ state, isIdle, wireSeq }) => {
                const sequence = this.hasSessionTracing && Number.isSafeInteger(wireSeq) ? wireSeq : undefined
                if (this.hasSessionTracing) {
                    this.traceSession('extension.prompt.receive', { wireSeq: sequence, state: Object.values(PromptState).includes(state) ? state : 'unknown', idle: isIdle === true })
                }
                this.emit(Events.promptChange, state, isIdle, sequence)
            }),
            this._notifier.onNotification(Notification.MVMInputPrompt, (promptString: string) => this.emit(Events.inputPrompt, promptString)),
            this._notifier.onNotification(Notification.DebuggingStateChange, (isDebugging) => {
                this._isCurrentlyDebugging = isDebugging;
                this.emit(Events.debuggingStateChanged, isDebugging);
            })
        );

        this._currentReadyPromise = createResolvablePromise();

        this._pendingUserEvals = 0;
    }

    /**
     *
     * @returns a promise that is resolved when MATLAB is connected an available
     */
    async getReadyPromise (): Promise<void> {
        return await this._currentReadyPromise;
    }

    /**
     *
     * @returns The current state of MATLAB
     */
    getMatlabState (): MatlabMVMConnectionState {
        return this._currentState;
    }

    /**
     *
     * @returns The current release of MATLAB
     */
    getMatlabRelease (): string | null {
        return this._currentRelease;
    }

    /**
     *
     * @returns The current release of MATLAB
     */
    isDebugging (): boolean {
        return this.getMatlabState() !== MatlabMVMConnectionState.DISCONNECTED && this._isCurrentlyDebugging;
    }

    /**
     * Whether MATLAB is currently handling user-initiated work.
     * @returns True while one or more user evaluations are pending.
     */
    isBusy (): boolean {
        return this._pendingUserEvals > 0;
    }

    get hasSessionTracing (): boolean {
        return this._sessionTrace !== undefined
    }

    traceSession (stage: string, fields: Record<string, unknown>): void {
        this._sessionTrace?.(`[Session Trace] ${JSON.stringify({ ms: Date.now(), stage, ...fields })}`)
    }

    private _handleMatlabStateChange (newState: MatlabStateUpdate): void {
        const oldState = this._currentState;
        this._currentState = MatlabMVMConnectionState[newState.state.toUpperCase() as keyof typeof MatlabMVMConnectionState];
        this._currentRelease = newState.release;

        if (this._currentState === MatlabMVMConnectionState.DISCONNECTED) {
            this._handleDisconnection();
        }

        this.emit(MVM.Events.stateChanged, oldState, this._currentState);

        if (this._currentState !== MatlabMVMConnectionState.DISCONNECTED) {
            this._pendingUserEvals = 0;
            this._currentReadyPromise.resolve();
        }
    }

    private _handleDisconnection (): void {
        const oldPromise = this._currentReadyPromise;
        this._currentReadyPromise = createResolvablePromise();
        oldPromise.reject();

        const requestMap = this._requestMap;
        this._requestMap = {};

        for (const requestIdToCancel in requestMap) {
            requestMap[requestIdToCancel].promise.reject();
            if (this.hasSessionTracing && requestMap[requestIdToCancel].kind === 'eval') {
                this.traceSession('extension.eval.settle', { ipcId: requestIdToCancel, settled: 'rejected', reason: 'disconnect' })
            }
        }

        this._pendingUserEvals = 0;
    }

    /**
     * Evaluate the given command.
     * @param command the command to run
     * @param isUserEval Only user evals contribute to the current busy state
     * @returns a promise that is resolved when the eval completes
     */
    eval (command: string, isUserEval: boolean = true, capabilitiesToRemove?: Capability[],
        origin: 'section' | 'terminal' | 'other' = 'other'): ResolvablePromise<void> {
        const requestId = this._getNewRequestId();
        const promise = createResolvablePromise();
        this._requestMap[requestId] = {
            promise,
            isUserEval,
            kind: 'eval'
        };

        if (isUserEval) {
            this._pendingUserEvals++;
        }

        this._currentReadyPromise.then(() => {
            if (this.hasSessionTracing) this.traceSession('extension.eval.send', { ipcId: requestId, origin })
            this._notifier.sendNotification(Notification.MVMEvalRequest, {
                requestId,
                command,
                isUserEval,
                capabilitiesToRemove
            });
        }, () => {
            // Ignored
        });

        return promise;
    }

    /**
     * Evaluate the given function
     * @param functionName The function to run
     * @param nargout the number of output arguments to request
     * @param args The arguments of the function
     * @returns A promise resolved when the feval completes
     */
    feval<T> (functionName: string, nargout: number, args: unknown[], isUserEval: boolean = false, capabilitiesToRemove?: Capability[]): ResolvablePromise<MVMError | {result: T[]}> {
        const requestId = this._getNewRequestId();
        const promise = createResolvablePromise<MatlabData>();
        this._requestMap[requestId] = {
            promise,
            isUserEval: false
        };

        this._currentReadyPromise.then(() => {
            if (this._sessionTrace != null) {
                const operation = functionName === 'evalin' && typeof args[1] === 'string' && /\bdbstatus\(/u.test(args[1])
                    ? 'dbstatus'
                    : ['evalin', 'addpath', 'which', 'dbstop', 'dbclear', 'rmpath'].includes(functionName) ? functionName : 'other'
                this.traceSession('extension.feval.send', { ipcId: requestId, operation })
            }
            this._notifier.sendNotification(Notification.MVMFevalRequest, {
                requestId,
                functionName,
                nargout,
                args,
                isUserEval,
                capabilitiesToRemove
            });
        }, () => {
            // Ignored
        });

        return promise;
    }

    /**
     * Interrupt all pending evaluations
     */
    interrupt (): void {
        this._notifier.sendNotification(Notification.MVMInterruptRequest);
    }

    private _handleEvalResponse (message: EvalResponse): void {
        const obj = this._requestMap[message.requestId];
        const ipcId = this.hasSessionTracing && typeof message.requestId === 'string' && /^[a-z0-9]{1,9}$/u.test(message.requestId)
            ? message.requestId : undefined
        if (this.hasSessionTracing) this.traceSession('extension.eval.match', { ipcId, matched: obj !== undefined })
        if (obj === undefined) {
            return;
        }
        const promise = obj.promise;
        if (this._requestMap[message.requestId].isUserEval) {
            this._pendingUserEvals--;
        }

        delete this._requestMap[message.requestId];
        if (message.error !== undefined) {
            promise.reject(new Error(message.error));
            if (this.hasSessionTracing) this.traceSession('extension.eval.settle', { ipcId, settled: 'rejected', reason: 'reply' })
        } else {
            promise.resolve();
            if (this.hasSessionTracing) this.traceSession('extension.eval.settle', { ipcId, settled: 'resolved', reason: 'reply' })
        }
    }

    private _handleFevalResponse (message: FEvalResponse): void {
        const obj = this._requestMap[message.requestId];
        if (this.hasSessionTracing) {
            const ipcId = typeof message.requestId === 'string' && /^[a-z0-9]{1,9}$/u.test(message.requestId) ? message.requestId : undefined
            this.traceSession('extension.feval.match', { ipcId, matched: obj !== undefined })
        }
        if (obj === undefined) {
            return;
        }
        const promise = obj.promise;
        if (this._requestMap[message.requestId].isUserEval) {
            this._pendingUserEvals--;
        }

        delete this._requestMap[message.requestId];
        promise.resolve(message.result);
    }

    private _getNewRequestId (): string {
        return Math.random().toString(36).substr(2, 9);
    }

    setBreakpoint (fileName: string, lineNumber: number, condition?: string, anonymousIndex?: number): ResolvablePromise<void> {
        const requestId = this._getNewRequestId();
        const promise = createResolvablePromise();
        this._requestMap[requestId] = {
            promise,
            isUserEval: false
        };

        this._currentReadyPromise.then(() => {
            this._notifier.sendNotification(Notification.MVMSetBreakpointRequest, {
                requestId,
                fileName,
                lineNumber,
                condition,
                anonymousIndex
            });
        }, () => {
            // Ignored
        });

        return promise;
    }

    clearBreakpoint (fileName: string, lineNumber: number, condition?: string, anonymousIndex?: number): ResolvablePromise<void> {
        const requestId = this._getNewRequestId();
        const promise = createResolvablePromise();
        this._requestMap[requestId] = {
            promise,
            isUserEval: false
        };

        this._currentReadyPromise.then(() => {
            this._notifier.sendNotification(Notification.MVMClearBreakpointRequest, {
                requestId,
                fileName,
                lineNumber,
                condition,
                anonymousIndex
            });
        }, () => {
            // Ignored
        });

        return promise;
    }

    private _handleBreakpointResponse (message: BreakpointResponse): void {
        const obj = this._requestMap[message.requestId];
        if (obj === undefined) {
            return;
        }
        const promise = obj.promise;
        delete this._requestMap[message.requestId];
        if (message.error === undefined) {
            promise.resolve();
        } else {
            promise.reject(new Error('MATLAB did not complete the breakpoint request.'));
        }
    }

    unpause (): void {
        this._currentReadyPromise.then(() => {
            this._notifier.sendNotification(Notification.MVMUnpauseRequest, {});
        }, () => {
            // Ignored
        });
    }

    dispose (): void {
        this._currentReadyPromise.reject();

        // Reject all active promises in the `_requestMap`
        const requestIds = Object.keys(this._requestMap);
        for (const requestId of requestIds) {
            const requestObj = this._requestMap[requestId];
            if (requestObj != null) {
                requestObj.promise.reject(new Error('MVM instance disposed'));
            }
        }
        this._requestMap = {}

        super.dispose();
    }
}
