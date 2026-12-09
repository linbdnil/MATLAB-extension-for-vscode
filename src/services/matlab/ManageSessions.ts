import * as vscode from 'vscode'

import { discoverMatlabSessions } from './SessionDiscovery'
import { describeSession, formatSessionDetails, isSameSession, RegisteredSession, SessionIdentity, SessionMetadata, sessionMetadata } from './SessionConnectionState'

export async function manageSessions (getActiveSession: () => SessionIdentity | undefined): Promise<void> {
    type SessionItem = vscode.QuickPickItem & { session?: SessionMetadata }
    const rescan: SessionItem = { label: '$(refresh) Rescan Sessions', alwaysShow: true }
    const empty: SessionItem = { label: 'No registered MATLAB sessions found', kind: vscode.QuickPickItemKind.Separator }
    let sessions: SessionMetadata[] | undefined

    try {
        while (true) {
            sessions ??= ((await discoverMatlabSessions()) as RegisteredSession[]).map(sessionMetadata)
            const activeSession = getActiveSession()
            const items: SessionItem[] = sessions.map(session => ({
                label: session.name,
                description: describeSession(session) + (isSameSession(activeSession, session) ? ' · Connected in this window' : ''),
                session
            }))
            if (items.length === 0) items.push(empty)

            const selected = await vscode.window.showQuickPick([...items, rescan], {
                title: 'MATLAB Sessions',
                placeHolder: sessions.length > 0 ? 'Select a session to view details' : 'No registered MATLAB sessions found',
                matchOnDescription: true
            })
            if (selected === undefined) return
            if (selected.session === undefined) {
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
            const action = await vscode.window.showQuickPick([details, copy, { label: 'Back to Sessions' }], {
                title: session.name,
                placeHolder: details.label + (details.description !== undefined ? ` · ${details.description}` : '')
            })
            if (action === undefined) return
            if (action === copy) {
                await vscode.env.clipboard.writeText(formatSessionDetails(session))
                void vscode.window.showInformationMessage('MATLAB session details copied.')
            }
        }
    } catch {
        void vscode.window.showErrorMessage('Could not read or show MATLAB sessions.')
    }
}
