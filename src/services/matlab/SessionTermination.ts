import * as vscode from 'vscode'
import { MVM, MatlabMVMConnectionState } from '../../commandwindow/MVM'
import { PromptState } from '../../commandwindow/MVMInterface'
import { isSameSession, SessionIdentity, SessionMetadata, formatSessionDetails } from './SessionConnectionState'
import { SessionRegistry } from './SessionRegistry'

export class SessionTermination {
    private ready = false
    private running = false
    readonly listeners: vscode.Disposable[]

    constructor (private readonly mvm: MVM, private readonly registry: SessionRegistry,
        private readonly active: () => SessionIdentity | undefined) {
        this.listeners = [
            mvm.on(MVM.Events.promptChange, (state: PromptState, idle: unknown) => { this.ready = state === PromptState.READY && idle === true }),
            mvm.on(MVM.Events.stateChanged, () => this.reset()),
            mvm.on(MVM.Events.inputPrompt, () => this.reset()),
            mvm.on(MVM.Events.debuggingStateChanged, (debugging: boolean) => { if (debugging) this.reset() })
        ]
    }

    reset (): void {
        this.ready = false
    }

    private canQuit (session: SessionIdentity): boolean {
        return isSameSession(this.active(), session) && this.ready &&
            this.mvm.getMatlabState() === MatlabMVMConnectionState.CONNECTED &&
            !this.mvm.isBusy() && !this.mvm.isDebugging()
    }

    async run (session: SessionMetadata, force: boolean): Promise<void> {
        if (this.running) return
        this.running = true
        try {
            if (!force && !this.canQuit(session)) {
                void vscode.window.showWarningMessage('MATLAB cannot quit while the current session or its idle state is unconfirmed.')
                return
            }
            const current = this.active()
            const button = force ? 'Force Terminate Session' : 'Quit MATLAB'
            const detail = formatSessionDetails(session) + '\n\n' + (force
                ? 'This may discard the Workspace, stop running programs, and affect instrument connections. External hardware may remain in its current operating state. Other editors may be using this session.'
                : 'Unsaved Workspace data may be lost. MATLAB can run finish.m, ask for confirmation, or cancel exit. MATLAB may become busy after the idle check.')
            if (await vscode.window.showWarningMessage(button + '?', { modal: true, detail }, button) !== button) return

            let result
            if (force) {
                result = await this.registry.processAction(session, 'force')
            } else {
                result = await this.registry.processAction(session, 'check')
                if (result === 'live') {
                    if (this.active() !== current || !this.canQuit(session)) {
                        void vscode.window.showWarningMessage('MATLAB was not asked to quit because the connection or idle state changed.')
                        return
                    }
                    this.reset()
                    void this.mvm.eval('quit').catch(() => undefined)
                    result = await this.registry.processAction(session, 'wait')
                    if (result === 'reused') result = 'exited'
                }
            }
            if (result === 'exited') {
                void vscode.window.showInformationMessage('The MATLAB session process has exited.')
            } else if (result === 'timeout') {
                void vscode.window.showWarningMessage(force
                    ? 'The MATLAB process did not signal exit within 15 seconds.'
                    : 'MATLAB exit was not confirmed. MATLAB may have rejected or canceled the request, or be waiting for confirmation.')
            } else {
                void vscode.window.showWarningMessage('MATLAB exit was not confirmed because the original process identity could not be verified.')
            }
        } catch {
            void vscode.window.showErrorMessage('Could not verify the MATLAB session or confirm its exit. Check the session and its permissions.')
        } finally {
            this.running = false
        }
    }
}
