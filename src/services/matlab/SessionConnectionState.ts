export interface RegisteredSession {
    id: string
    pid: number
    startedAt: string
    name: string
    release: string
    desktop: boolean
    ownership: 'independent'
    endpoint: string
    certificatePath: string
    apiKeyPath: string
}
export type SessionIdentity = Pick<RegisteredSession, 'id' | 'pid' | 'startedAt'>
export type SessionMetadata = Pick<RegisteredSession, 'id' | 'pid' | 'startedAt' | 'name' | 'release' | 'desktop'>
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected'

export function sessionMetadata ({ id, pid, startedAt, name, release, desktop }: RegisteredSession): SessionMetadata {
    return { id, pid, startedAt, name: name.replace(/[\r\n]+/g, ' ').trim(), release, desktop }
}

export function isSameSession (left: SessionIdentity | undefined, right: SessionIdentity): boolean {
    return left !== undefined && left.id === right.id && left.pid === right.pid && left.startedAt === right.startedAt
}

export function describeSession (session: SessionMetadata): string {
    return `${session.release} · PID ${session.pid} · ${session.desktop ? 'Desktop' : 'Headless'}`
}

export function formatSessionDetails (session: SessionMetadata): string {
    return [
        `Session Name: ${session.name}`,
        `MATLAB Release: ${session.release}`,
        `PID: ${session.pid}`,
        `Launch Mode: ${session.desktop ? 'Desktop' : 'Headless'}`,
        'Session Type: Persistent',
        `Started (UTC): ${session.startedAt}`,
        `Session ID: ${session.id}`
    ].join('\n')
}

/** Tracks what this window can identify from the current LS connection attempt. */
export class SessionConnectionState {
    status: ConnectionStatus = 'disconnected'
    activeSession?: SessionMetadata
    release?: string

    private startupSession?: SessionMetadata
    private startupTargetUncertain = false
    private attempt = 0
    private creatingPersistent = false
    private createdSession?: SessionMetadata

    get generation (): number { return this.attempt }

    get type (): 'Temporary' | 'Persistent' | undefined {
        if (this.status !== 'connected') return
        if (this.activeSession !== undefined) return 'Persistent'
        if (!this.startupTargetUncertain && !this.creatingPersistent) return 'Temporary'
    }

    get connectingTarget (): SessionMetadata | undefined {
        if (this.status !== 'connecting' || this.creatingPersistent || this.startupTargetUncertain) return
        return this.startupSession
    }

    resetServer (target?: RegisteredSession): void {
        this.disconnect()
        this.startupSession = target === undefined ? undefined : sessionMetadata(target)
        this.startupTargetUncertain = false
    }

    renameSession (identity: SessionIdentity, name: string): void {
        for (const session of [this.startupSession, this.createdSession, this.activeSession]) {
            if (session !== undefined && isSameSession(session, identity)) session.name = name
        }
    }

    requestNewSession (): void {
        // A reused LS may already have started an implicit connection before receiving createNew.
        if (this.startupSession !== undefined) this.startupTargetUncertain = true
    }

    beginPersistentLaunch (): number | undefined {
        if (this.status !== 'connecting' || this.creatingPersistent) return
        // The LS only requests a launch after it has bypassed its startup target.
        this.startupSession = undefined
        this.startupTargetUncertain = false
        this.creatingPersistent = true
        return this.attempt
    }

    completePersistentLaunch (attempt: number, session: RegisteredSession): boolean {
        if (this.status !== 'connecting' || this.attempt !== attempt || !this.creatingPersistent || this.createdSession !== undefined) return false
        this.createdSession = sessionMetadata(session)
        return true
    }

    updateStatus (status: ConnectionStatus): void {
        if (status === 'disconnected') {
            this.disconnect()
        } else if (status === 'connecting' && this.status === 'disconnected') {
            this.status = 'connecting'
        } else if (status === 'connected' && this.status === 'connecting') {
            this.activeSession = this.creatingPersistent
                ? this.createdSession
                : this.startupTargetUncertain ? undefined : this.startupSession
            this.status = 'connected'
        }
    }

    private disconnect (): void {
        this.attempt++
        this.status = 'disconnected'
        this.activeSession = undefined
        this.release = undefined
        this.createdSession = undefined
        this.creatingPersistent = false
    }
}
