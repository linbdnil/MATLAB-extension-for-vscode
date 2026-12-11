import * as vscode from 'vscode'

import { discoverMatlabSessions } from './SessionDiscovery'
import { describeSession, formatSessionDetails, isSameSession, RegisteredSession, SessionConnectionState, SessionIdentity, SessionMetadata, sessionMetadata } from './SessionConnectionState'
import { SessionRegistry, validateSessionName } from './SessionRegistry'

interface SessionActions {
    localWindows: boolean
    connect: (session: SessionIdentity) => Promise<void>
    disconnect: () => Promise<void>
    create?: (selection: { executable?: string, name?: string }, desktop: boolean) => Promise<RegisteredSession>
    install: () => Promise<void>
    terminate: (session: SessionMetadata, force: boolean) => Promise<void>
    rename: (session: SessionIdentity, name: string) => void
}

export async function manageSessions (
    connection: SessionConnectionState,
    registry: SessionRegistry,
    actions: SessionActions
): Promise<void> {
    type SessionItem = vscode.QuickPickItem & { session?: SessionMetadata }
    const rescan: SessionItem = { label: '$(refresh) Rescan Sessions', alwaysShow: true }
    const cleanup: SessionItem = { label: 'Clean Up Stale Session Records', alwaysShow: true }
    const create: SessionItem = { label: 'Create Independent Session...', alwaysShow: true }
    const install: SessionItem = { label: 'Install or Update Session Launcher', alwaysShow: true }
    let sessions: SessionMetadata[] | undefined

    try {
        while (true) {
            if (sessions === undefined) {
                try {
                    sessions = actions.localWindows ? (await discoverMatlabSessions()).map(sessionMetadata) : []
                } catch {
                    void vscode.window.showErrorMessage('Could not discover MATLAB sessions.')
                    sessions = []
                }
            }
            const { activeSession, connectingTarget, status, type, generation } = connection
            const current = activeSession ?? connectingTarget
            const listed = current !== undefined
                ? [current, ...sessions.filter(session => !isSameSession(current, session))]
                : sessions
            const items: SessionItem[] = listed.map(session => {
                let connectionLabel = 'Running'
                if (isSameSession(activeSession, session)) connectionLabel = 'Connected in this window'
                else if (isSameSession(connectingTarget, session)) connectionLabel = 'Connecting in this window'
                return { label: session.name, description: `Independent · ${describeSession(session)} · ${connectionLabel}`, session }
            })
            const windowSession: SessionItem = {
                label: type === 'Temporary' ? 'Extension Managed Session' : 'Current MATLAB Connection',
                description: [connection.release, status === 'connected' ? 'Connected in this window' : 'Connecting in this window']
                    .filter(Boolean).join(' · ')
            }
            if (current === undefined && status !== 'disconnected') items.unshift(windowSession)
            const hasSessions = items.length > 0
            if (actions.create !== undefined) items.push(create)
            items.push(rescan)
            if (actions.localWindows) items.push(cleanup, install)

            const selected = await vscode.window.showQuickPick(items, {
                title: 'MATLAB Sessions',
                placeHolder: hasSessions ? 'Select a session or action' : 'No MATLAB sessions found',
                matchOnDescription: true
            })
            if (selected === undefined) return
            if (selected.session === undefined) {
                if (selected === cleanup) await cleanUpStaleSessions(registry)
                if (selected === install) await actions.install()
                if (selected === create && actions.create !== undefined) await createIndependentSession(actions.create, actions.connect)
                if (selected === windowSession && status === 'connected' && connection.generation === generation) {
                    const disconnect = type === 'Temporary' ? 'Disconnect and Close MATLAB' : 'Disconnect'
                    const choice = await vscode.window.showQuickPick([disconnect, 'Back to Sessions'], { title: selected.label })
                    if (choice === disconnect && connection.generation === generation) await actions.disconnect()
                }
                sessions = undefined
                continue
            }

            const session = selected.session
            const details = {
                label: 'Independent · ' + describeSession(session),
                description: isSameSession(connection.activeSession, session) ? 'Connected in this window' : undefined,
                detail: `Started (UTC): ${session.startedAt} · ID: ${session.id}`,
                kind: vscode.QuickPickItemKind.Separator
            }
            const copy = { label: 'Copy Session Details', detail: details.detail }
            const rename = { label: 'Rename Session' }
            const quit = { label: 'Quit MATLAB...' }
            const force = { label: 'Force Terminate Session...' }
            const connectedHere = isSameSession(connection.activeSession, session)
            const connect = { label: connectedHere ? 'Disconnect' : connection.status === 'connected' ? 'Switch to This Session...' : 'Connect' }
            const terminationActions = connectedHere ? [quit, force] : [force]
            const connectionItems = connection.status === 'connecting' ? [] : [connect]
            const action = await vscode.window.showQuickPick([details, ...connectionItems, copy, rename, ...terminationActions, { label: 'Back to Sessions' }], {
                title: session.name,
                placeHolder: details.label + (details.description !== undefined ? ` · ${details.description}` : '')
            })
            if (action === undefined) return
            if (action === connect) {
                if (connectedHere) {
                    if (isSameSession(connection.activeSession, session)) await actions.disconnect()
                } else {
                    await actions.connect(session)
                }
                sessions = undefined
            } else if (action === copy) {
                await vscode.env.clipboard.writeText(formatSessionDetails(session))
                void vscode.window.showInformationMessage('MATLAB session details copied.')
            } else if (action === quit || action === force) {
                await actions.terminate(session, action === force)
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
                        actions.rename(session, name.trim())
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

async function createIndependentSession (
    launch: NonNullable<SessionActions['create']>,
    connect: SessionActions['connect']
): Promise<void> {
    const browse = 'Browse for MATLAB Executable...'
    const executableChoice = await vscode.window.showQuickPick(['Use Configured or Default MATLAB', browse], {
        title: 'Create Independent Session',
        placeHolder: 'Select the MATLAB executable'
    })
    if (executableChoice === undefined) return
    let executable: string | undefined
    if (executableChoice === browse) {
        const files = await vscode.window.showOpenDialog({
            canSelectMany: false,
            filters: { Executables: ['exe'] },
            openLabel: 'Select MATLAB Executable'
        })
        if (files?.[0]?.scheme !== 'file') return
        executable = files[0].fsPath
    }
    const name = await vscode.window.showInputBox({
        title: 'Create Independent Session',
        prompt: 'Session name (optional)',
        validateInput: value => value.trim() === '' ? undefined : validateSessionName(value)
    })
    if (name === undefined) return
    const mode = await vscode.window.showQuickPick(['Desktop', 'Headless'], { placeHolder: 'Select how to start MATLAB' })
    if (mode === undefined) return

    let session: RegisteredSession
    try {
        session = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Starting MATLAB and waiting for session registration'
        }, async () => await launch({ executable, name: name.trim() }, mode === 'Desktop'))
    } catch (error) {
        void vscode.window.showErrorMessage(error instanceof Error ? error.message : 'Could not start the Independent MATLAB session.')
        return
    }
    const connectNow = 'Connect Now'
    const choice = await vscode.window.showQuickPick([connectNow, 'Keep Running'], { title: `${session.name} is ready` })
    if (choice === connectNow) await connect(session)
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
