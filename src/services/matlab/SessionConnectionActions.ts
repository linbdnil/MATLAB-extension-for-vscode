import { ConnectionStatus, isSameSession, RegisteredSession, SessionConnectionState, SessionIdentity } from './SessionConnectionState'

interface ConnectionActions {
    resolve: (identity: SessionIdentity) => Promise<RegisteredSession | undefined>
    confirmManagedClose: () => Promise<boolean>
    disconnect: () => Promise<void>
    prepare: (session?: RegisteredSession) => Promise<void>
    connect: (createNew: boolean) => Promise<void>
}

export class SessionConnectionActions {
    private running = false
    private waiting?: (status: ConnectionStatus) => void
    private requestedDisconnect?: number

    constructor (
        private readonly state: SessionConnectionState,
        private readonly actions: ConnectionActions,
        private readonly timeout = 45000
    ) {}

    get disconnecting (): boolean { return this.requestedDisconnect === this.state.generation }

    notify (status: ConnectionStatus): void {
        this.waiting?.(status)
    }

    async run (action: SessionIdentity | 'new' | 'disconnect'): Promise<void> {
        if (this.running || this.state.status === 'connecting') return
        this.running = true
        const initialStatus = this.state.status
        const initialAttempt = this.state.generation
        try {
            const identity = typeof action === 'object' ? action : undefined
            if (identity !== undefined && isSameSession(this.state.activeSession, identity)) return
            if (action === 'new' && initialStatus !== 'disconnected') return

            let target = identity === undefined ? undefined : await this.resolve(identity)
            if (this.state.generation !== initialAttempt || this.state.status !== initialStatus) return
            if (initialStatus === 'connected') {
                if (action !== 'disconnect' && this.state.type !== 'Persistent' && !await this.actions.confirmManagedClose()) return
                if (this.state.generation !== initialAttempt || this.state.status !== initialStatus) return
                this.requestedDisconnect = initialAttempt
                await this.waitForStatus('disconnected', async () => {
                    try {
                        await this.actions.disconnect()
                    } catch (error) {
                        this.requestedDisconnect = undefined
                        throw error
                    }
                })
                if (action === 'disconnect') return
                if (identity !== undefined) target = await this.resolve(identity)
            }
            if (action === 'disconnect' || this.state.status !== 'disconnected') return

            await this.waitForStatus(target === undefined ? 'any' : 'settled', async seen => {
                await this.actions.prepare(target)
                // An LS restarted with onStart may already have attempted the selected target.
                if (!seen()) await this.actions.connect(action === 'new')
            })
        } finally {
            this.running = false
        }
    }

    private async resolve (identity: SessionIdentity): Promise<RegisteredSession> {
        const target = await this.actions.resolve(identity)
        if (target === undefined || !isSameSession(target, identity)) {
            throw new Error('The selected MATLAB session is no longer available. Rescan and try again.')
        }
        return target
    }

    private async waitForStatus (
        expected: 'disconnected' | 'settled' | 'any',
        start: (seen: () => boolean) => Promise<void>
    ): Promise<void> {
        let seen = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const result = new Promise<ConnectionStatus | undefined>(resolve => {
            timer = setTimeout(() => { resolve(undefined) }, this.timeout)
            this.waiting = status => {
                seen = true
                if (expected === 'any' || status === 'disconnected' || (expected === 'settled' && status === 'connected')) resolve(status)
            }
        })
        try {
            await start(() => seen)
            const status = await result
            if (status === undefined) {
                throw new Error(expected === 'disconnected'
                    ? 'MATLAB disconnection was not confirmed. Check the current connection before trying again.'
                    : 'MATLAB connection was not confirmed. Check the current connection before trying again.')
            }
            // The status handler reports a failed registered attachment with the target name.
        } finally {
            clearTimeout(timer)
            this.waiting = undefined
        }
    }
}
