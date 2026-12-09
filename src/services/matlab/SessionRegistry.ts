import { execFile } from 'node:child_process'
import * as path from 'node:path'

import { getSessionRegistryRoot } from './SessionDiscovery'
import { SessionIdentity, SessionMetadata } from './SessionConnectionState'

type StaleSession = SessionMetadata & { reason: 'exited' | 'reused' }

export function validateSessionName (value: string): string | undefined {
    if (value.trim() === '') return 'Enter a session name.'
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) return 'Remove control characters from the session name.'
}

export class SessionRegistry {
    constructor (private readonly script: string, private readonly root: string | undefined = getSessionRegistryRoot()) {}

    async rename (session: SessionIdentity, name: string): Promise<void> {
        const error = validateSessionName(name)
        if (error !== undefined) throw new Error(error)
        await this.run('rename', { session: { id: session.id, pid: session.pid, startedAt: session.startedAt }, name: name.trim() })
    }

    async scanStale (): Promise<StaleSession[]> {
        return await this.run('scan') as StaleSession[]
    }

    async cleanup (sessions: SessionIdentity[]): Promise<number> {
        return await this.run('cleanup', { sessions: sessions.map(({ id, pid, startedAt }) => ({ id, pid, startedAt })) }) as number
    }

    async processAction ({ id, pid, startedAt }: SessionIdentity, action: 'force' | 'check' | 'wait'): Promise<string> {
        return await this.run(action, { session: { id, pid, startedAt } }) as string
    }

    private async run (action: 'rename' | 'scan' | 'cleanup' | 'force' | 'check' | 'wait', data: object = {}): Promise<unknown> {
        if (this.root === undefined || process.env.SystemRoot === undefined || process.platform !== 'win32') {
            throw new Error('Session registry management requires a local Windows environment.')
        }
        const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        const env = { ...process.env }
        delete env.PSModulePath
        return await new Promise((resolve, reject) => {
            const child = execFile(powershell, [
                '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script
            ], { env, windowsHide: true, timeout: 30000 }, (error, stdout) => {
                if (error !== null) {
                    reject(new Error('Could not update or inspect the MATLAB session registry.'))
                    return
                }
                try { resolve(JSON.parse(stdout)) } catch { reject(new Error('Invalid response from the MATLAB session registry.')) }
            })
            child.stdin?.on('error', () => reject(new Error('Could not communicate with the MATLAB session registry.')))
            child.stdin?.end(JSON.stringify({ root: this.root, action, ...data }), 'utf8')
        })
    }
}
