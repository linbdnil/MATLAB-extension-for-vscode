import * as vscode from 'vscode'

import { discoverMatlabSessions } from './SessionDiscovery'
import { describeSession, formatSessionDetails, isSameSession, RegisteredSession, SessionIdentity, SessionMetadata, sessionMetadata } from './SessionConnectionState'
import { SessionRegistry, validateSessionName } from './SessionRegistry'

export async function manageSessions (
    getActiveSession: () => SessionIdentity | undefined,
    registry: SessionRegistry,
    terminate: (session: SessionMetadata, force: boolean) => Promise<void>,
    updateSessionName: (session: SessionIdentity, name: string) => void
): Promise<void> {
    type SessionItem = vscode.QuickPickItem & { session?: SessionMetadata }
    const rescan: SessionItem = { label: '$(refresh) Rescan Sessions', alwaysShow: true }
    const cleanup: SessionItem = { label: 'Clean Up Stale Session Records', alwaysShow: true }
    const empty: SessionItem = { label: 'No registered MATLAB sessions found', kind: vscode.QuickPickItemKind.Separator }
    let sessions: SessionMetadata[] | undefined

    try {
        while (true) {
            if (sessions === undefined) {
                try {
                    sessions = ((await discoverMatlabSessions()) as RegisteredSession[]).map(sessionMetadata)
                } catch {
                    void vscode.window.showErrorMessage('Could not discover MATLAB sessions.')
                    sessions = []
                }
            }
            const activeSession = getActiveSession()
            const items: SessionItem[] = sessions.map(session => ({
                label: session.name,
                description: describeSession(session) + (isSameSession(activeSession, session) ? ' · Connected in this window' : ''),
                session
            }))
            if (items.length === 0) items.push(empty)

            const selected = await vscode.window.showQuickPick([...items, rescan, cleanup], {
                title: 'MATLAB Sessions',
                placeHolder: sessions.length > 0 ? 'Select a session to view details' : 'No registered MATLAB sessions found',
                matchOnDescription: true
            })
            if (selected === undefined) return
            if (selected.session === undefined) {
                if (selected === cleanup) await cleanUpStaleSessions(registry)
                sessions = undefined
                continue
            }

            const session = selected.session
            const details = {
                label: 'Persistent · ' + describeSession(session),
                description: isSameSession(getActiveSession(), session) ? 'Connected in this window' : undefined,
                detail: `Started (UTC): ${session.startedAt} · ID: ${session.id}`,
                kind: vscode.QuickPickItemKind.Separator
            }
            const copy = { label: 'Copy Session Details', detail: details.detail }
            const rename = { label: 'Rename Session' }
            const quit = { label: 'Quit MATLAB...' }
            const force = { label: 'Force Terminate Session...' }
            const terminationActions = isSameSession(getActiveSession(), session) ? [quit, force] : [force]
            const action = await vscode.window.showQuickPick([details, copy, rename, ...terminationActions, { label: 'Back to Sessions' }], {
                title: session.name,
                placeHolder: details.label + (details.description !== undefined ? ` · ${details.description}` : '')
            })
            if (action === undefined) return
            if (action === copy) {
                await vscode.env.clipboard.writeText(formatSessionDetails(session))
                void vscode.window.showInformationMessage('MATLAB session details copied.')
            } else if (action === quit || action === force) {
                await terminate(session, action === force)
                sessions = undefined
            } else if (action === rename) {
                const name = await vscode.window.showInputBox({
                    title: 'Rename MATLAB Session',
                    value: session.name,
                    validateInput: validateSessionName
                })
                if (name !== undefined && name.trim() !== session.name) {
                    try {
                        await registry.rename(session, name)
                        updateSessionName(session, name.trim())
                    } catch {
                        void vscode.window.showErrorMessage('Could not rename the MATLAB session. Rescan and try again.')
                    }
                    sessions = undefined
                }
            }
        }
    } catch {
        void vscode.window.showErrorMessage('Could not read or show MATLAB sessions.')
    }
}

async function cleanUpStaleSessions (registry: SessionRegistry): Promise<void> {
    try {
        const stale = await registry.scanStale()
        if (stale.length === 0) {
            void vscode.window.showInformationMessage('No confirmed stale MATLAB session records found.')
            return
        }
        const records = stale.map(session =>
            `${session.name} · ${describeSession(session)} · ${session.startedAt} · ${session.reason === 'exited' ? 'Process exited' : 'PID reused'}`)
        const confirm = 'Remove Stale Records'
        const choice = await vscode.window.showWarningMessage(
            `Remove ${stale.length} stale MATLAB session record${stale.length === 1 ? '' : 's'}?`,
            { modal: true, detail: records.join('\n') },
            confirm
        )
        if (choice !== confirm) return
        const removed = await registry.cleanup(stale)
        void vscode.window.showInformationMessage(`Removed ${removed} of ${stale.length} stale MATLAB session records.`)
    } catch {
        void vscode.window.showErrorMessage('Could not check or clean up stale MATLAB session records.')
    }
}
