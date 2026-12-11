// Copyright 2022-2026 The MathWorks, Inc.

import * as path from 'path'
import { access } from 'node:fs/promises'

import * as vscode from 'vscode'
import {
    LanguageClientOptions, LSPErrorCodes, ResponseError, ServerOptions, State, TransportKind
} from 'vscode-languageclient/node'

import ExecutionCommandProvider from './commandwindow/ExecutionCommandProvider'
import { MatlabLanguageClient } from './services/help/MatlabLanguageClient'
import { registerConciseFeatures } from './services/ConciseFeatures'
import MultiClientNotifier from './commandwindow/MultiClientNotifier'
import { MatlabMVMConnectionState, MVM } from './commandwindow/MVM'
import TerminalService from './commandwindow/TerminalService'
import MatlabDebugger from './debug/MatlabDebugger'
import NotificationConstants from './notifications/NotificationConstants'
import Notification from './notifications/Notifications'
import DefaultEditorService from './services/defaultEditor/DefaultEditorService'
import DeprecationPopupService from './services/deprecation/DeprecationPopupService'
import { SectionModel } from './services/sections/model/SectionModel'
import SectionStylingService from './services/sections/view/SectionStylingService'
import TelemetryLogger, { TelemetryEvent } from './services/telemetry/TelemetryLogger'
import * as LicensingUtils from './utils/LicensingUtils'
import BaseService from './services/BaseService'
import WorkspaceBrowserProvider from './workspacebrowser/WorkspaceBrowserProvider'
import VariableViewerService from './variableviewer/VariableViewerService'
import VariableViewerPanelManager from './variableviewer/VariableViewerPanelManager'
import MatlabProjectService from './services/projects/MatlabProjectService'
import MatlabTestService from './services/testing/MatlabTestService'
import { discoverMatlabSessions, findMatlabSession, getSessionRegistryRoot } from './services/matlab/SessionDiscovery'
import { launchPersistentMatlab } from './services/matlab/SessionLauncher'
import { deploySessionLauncher } from './services/matlab/LauncherDeployment'

import { manageSessions } from './services/matlab/ManageSessions'
import { SessionConnectionActions } from './services/matlab/SessionConnectionActions'
import { ConnectionStatus, isSameSession, RegisteredSession, SessionConnectionState, SessionIdentity } from './services/matlab/SessionConnectionState'
import { SessionRegistry } from './services/matlab/SessionRegistry'
import { SessionTermination } from './services/matlab/SessionTermination'

const CONNECTION_STATUS_COMMAND = 'matlab.changeMatlabConnection'
const OPEN_SETTINGS_COMMAND = 'workbench.action.openSettings'
const MATLAB_INSTALL_PATH_SETTING = 'MATLAB.installPath'
export const CONNECTION_STATUS_LABELS = {
    CONNECTED: 'MATLAB: Connected',
    NOT_CONNECTED: 'MATLAB: Not Connected',
    CONNECTING: 'MATLAB: Establishing Connection'
}

export let extension: MatlabExtension | null = null

export async function activate (context: vscode.ExtensionContext): Promise<MatlabExtension['symbolApi']> {
    extension = new MatlabExtension(context)
    if (process.platform === 'win32') void extension.installSessionLauncher(context, false)
    await extension.start()
    return extension.symbolApi
}

export async function deactivate (): Promise<void> {
    await extension?.dispose()
    extension = null
}

/**
 * Class defining the logic for the MATLAB extension for VS Code
 */
class MatlabExtension extends BaseService {
    readonly symbolApi: ReturnType<typeof registerConciseFeatures>['symbolApi']
    private readonly client: MatlabLanguageClient
    private readonly diagnosticArgs = getSessionDiagnosticArgs()
    private readonly serverArgs = getServerArgs(this.diagnosticArgs)
    private registeredSession?: RegisteredSession
    private choosingSession = false
    private managingSessions = false
    private readonly sessionTermination: SessionTermination
    private readonly sessionConnection = new SessionConnectionState()
    private readonly connectionActions: SessionConnectionActions
    private launcherDeployment?: Promise<string>

    private readonly telemetryLogger: TelemetryLogger
    private readonly sectionModel: SectionModel
    private readonly mvm: MVM
    private readonly matlabDebugger: MatlabDebugger
    private readonly terminalService: TerminalService
    private readonly executionCommandProvider: ExecutionCommandProvider

    private readonly connectionStatusNotification: vscode.StatusBarItem

    constructor (context: vscode.ExtensionContext) {
        super()

        this.client = this.setupLanguageServer(context)

        // =============== Initialize Services =============== //

        // Initialize Telemetry Logger
        this.telemetryLogger = new TelemetryLogger(context.extension.packageJSON.version)
        this.telemetryLogger.logEvent({
            eventKey: 'ML_VS_CODE_ENVIRONMENT',
            data: {
                machine_hash: vscode.env.machineId,
                locale: vscode.env.language,
                os_platform: process.platform,
                vs_code_version: vscode.version
            }
        })

        // Initialize MVM, Terminal, and Debugger
        const multiclientNotifier = new MultiClientNotifier(this.client)
        const traceSession = this.diagnosticArgs.length !== 0
        this.mvm = new MVM(multiclientNotifier, traceSession ? message => this.client.outputChannel.appendLine(message) : undefined)
        this.terminalService = new TerminalService(multiclientNotifier, this.mvm, context)
        this.connectionActions = new SessionConnectionActions(this.sessionConnection, {
            resolve: async identity => {
                const root = getSessionRegistryRoot()
                return root === undefined ? undefined : await findMatlabSession(root, identity.id)
            },
            confirmManagedClose: async () => {
                const confirm = 'Switch Session'
                const message = this.sessionConnection.type === 'Temporary'
                    ? 'Switching sessions will close the current MATLAB process.'
                    : 'Switching sessions may close the current MATLAB process because its ownership is unconfirmed.'
                return await vscode.window.showWarningMessage(message, { modal: true }, confirm) === confirm
            },
            disconnect: async () => {
                await this.sendConnectionActionNotification('disconnect')
                this.terminalService.closeTerminal()
            },
            prepare: async session => { await this.prepareSessionConnection(session) },
            connect: async createNew => { await this.sendConnectionActionNotification('connect', createNew) }
        })
        this.executionCommandProvider = new ExecutionCommandProvider(this.mvm, this.terminalService, this.telemetryLogger)
        this.matlabDebugger = new MatlabDebugger(this.mvm, multiclientNotifier, this.telemetryLogger, this.terminalService)

        // Initialize Deprecation Popup Service
        const deprecationPopupService = new DeprecationPopupService(context, this.client)

        // Initialize Default Editor Service
        const defaultEditorService = new DefaultEditorService(this.client, this.mvm)

        // Initialize Section Model & Styling
        this.sectionModel = new SectionModel(this.client)
        const sectionStylingService = new SectionStylingService(this.sectionModel)
        const concise = registerConciseFeatures({
            client: this.client,
            mvm: this.mvm,
            terminalService: this.terminalService,
            sectionModel: this.sectionModel,
            execution: this.executionCommandProvider
        })
        this.symbolApi = concise.symbolApi
        this.own(concise)

        // Initialize MATLAB Project Service
        const matlabProjectService = new MatlabProjectService(this.client, this.mvm, this.telemetryLogger)

        // Initialize MATLAB Test Service
        const matlabTestService = new MatlabTestService(this.client, this.mvm, this.telemetryLogger, context)

        // Add all disposable services to context subscriptions
        this.own(
            this.telemetryLogger,
            multiclientNotifier,
            this.mvm,
            this.terminalService,
            this.executionCommandProvider,
            this.matlabDebugger,
            deprecationPopupService,
            defaultEditorService,
            this.sectionModel,
            sectionStylingService,
            matlabProjectService,
            matlabTestService
        )

        // =============== Setup UI Affordances =============== //

        // Set up MATLAB connection status bar indicator
        this.connectionStatusNotification = vscode.window.createStatusBarItem()
        this.updateConnectionStatusBar()
        this.own(this.mvm.on(MVM.Events.stateChanged, (_previous: MatlabMVMConnectionState, state: MatlabMVMConnectionState) => {
            if (state === MatlabMVMConnectionState.DISCONNECTED) {
                this.sessionConnection.release = undefined
            } else if (this.sessionConnection.status !== 'disconnected') {
                this.sessionConnection.release = this.mvm.getMatlabRelease() ?? undefined
            }
            this.updateConnectionTooltip()
        }))
        this.connectionStatusNotification.command = CONNECTION_STATUS_COMMAND
        this.connectionStatusNotification.show()

        this.own(this.connectionStatusNotification)

        // =============== Setup VS Code Commands =============== //
        const registry = new SessionRegistry(context.asAbsolutePath(path.join('scripts', 'ManageSessionRegistry.ps1')))
        this.sessionTermination = new SessionTermination(this.mvm, registry, () => this.sessionConnection.activeSession)
        this.own(...this.sessionTermination.listeners)
        this.own(
            vscode.commands.registerCommand(CONNECTION_STATUS_COMMAND, () => this.handleChangeMatlabConnection()),
            vscode.commands.registerCommand('matlab.installSessionLauncher', () => this.installSessionLauncher(context, true)),
            vscode.commands.registerCommand('matlab.manageSessions', async () => {
                if (this.managingSessions) return
                this.managingSessions = true
                try {
                    const localWindows = vscode.env.remoteName === undefined && getSessionRegistryRoot() !== undefined
                    await manageSessions(this.sessionConnection, registry, {
                        localWindows,
                        connect: async session => { await this.runSessionAction(session) },
                        disconnect: async () => { await this.runSessionAction('disconnect') },
                        create: vscode.workspace.isTrusted && localWindows
                            ? async (selection, desktop) => {
                                const launcher = await this.getUserSessionLauncher(context)
                                const installPath = vscode.workspace.getConfiguration('MATLAB').get<string>('installPath', '').trim()
                                const folder = vscode.workspace.workspaceFolders?.[0]?.uri
                                return await launchPersistentMatlab(launcher, installPath, desktop, folder?.scheme === 'file' ? folder.fsPath : undefined, selection)
                            }
                            : undefined,
                        install: async () => { await this.installSessionLauncher(context, true) },
                        terminate: async (session, force) => { await this.sessionTermination.run(session, force) },
                        rename: (session, name) => { this.updateSessionName(session, name) }
                    })
                } finally {
                    this.managingSessions = false
                }
            }),

            vscode.commands.registerCommand('matlab.runFile', async () => await this.executionCommandProvider.handleRunFile()),
            vscode.commands.registerCommand('matlab.runSection', () => concise.runSection()),
            vscode.commands.registerCommand('matlab.runSectionAndAdvance', () => concise.runSection(true)),
            vscode.commands.registerCommand('matlab.runSelection', () => concise.runSelection()),
            vscode.commands.registerCommand('matlab.interrupt', () => this.executionCommandProvider.handleInterrupt()),
            vscode.commands.registerCommand('matlab.openCommandWindow', this.handleOpenCommandWindow.bind(this)),
            vscode.commands.registerCommand('matlab.addFolderToPath', async (uri: vscode.Uri) => await this.executionCommandProvider.handleAddFolderToPath(uri)),
            vscode.commands.registerCommand('matlab.addFolderAndSubfoldersToPath', async (uri: vscode.Uri) => await this.executionCommandProvider.handleAddFolderAndSubfoldersToPath(uri)),
            vscode.commands.registerCommand('matlab.changeDirectory', async (uri: vscode.Uri) => await this.executionCommandProvider.handleChangeDirectory(uri)),
            vscode.commands.registerCommand('matlab.openFile', async (uri: vscode.Uri) => await this.executionCommandProvider.handleOpenFile(uri)),
            vscode.commands.registerCommand('matlab.showLanguageServerOutput', () => this.client.outputChannel.show())
        )

        // =============== Setup Licensing & Sign-on =============== //

        // Register a custom command which allows the user enable / disable Sign In options.
        // Using this custom command would be an alternative approach to going to enabling the setting.
        this.own(vscode.commands.registerCommand('matlab.enableSignIn', async () => await handleEnableSignIn()))

        // Setup listeners only if licensing workflows are enabled.
        // Any further changes to the configuration settings will be handled by configChangeListener.
        if (LicensingUtils.isSignInSettingEnabled()) {
            LicensingUtils.setupLicensingListeners(this.client)
        }

        // =============== Setup Additional Handlers =============== //

        // Set up event listener to react to changes in VS Code's configuration
        this.own(vscode.workspace.onDidChangeConfiguration(() => this.handleConfigurationChanged))

        // Initialize workspace browser — the provider handles lifecycle internally via MVM events
        const workspaceBrowserProvider = new WorkspaceBrowserProvider(context, multiclientNotifier, this.mvm, this.telemetryLogger)
        this.own(
            vscode.window.registerWebviewViewProvider('workspaceBrowserSidebarView', workspaceBrowserProvider),
            workspaceBrowserProvider
        )

        // Initialize Variable Viewer — service bridges LSP notifications, panel manager owns tabs
        const variableViewerService = new VariableViewerService(multiclientNotifier)
        const variableViewerPanelManager = new VariableViewerPanelManager(
            context, variableViewerService, this.mvm, this.telemetryLogger,
            workspaceBrowserProvider.onWorkspaceRefreshed,
            workspaceBrowserProvider.onVariableRenamed,
            concise.openWorkspaceVariable
        )
        this.own(
            variableViewerService,
            variableViewerPanelManager
        )
    }

    /**
     * Starts the langauge client
     */
    async start (): Promise<void> {
        if (vscode.workspace.isTrusted) {
            await this.client.start()
        } else {
            this.showUntrustedWorkspaceError()

            this.own(vscode.workspace.onDidGrantWorkspaceTrust(async () => {
                await this.client.start()
            }))
        }
    }

    private deployLauncher (context: vscode.ExtensionContext): Promise<string> {
        this.launcherDeployment ??= deploySessionLauncher(context.extensionPath).finally(() => {
            this.launcherDeployment = undefined
        })
        return this.launcherDeployment
    }

    private async getUserSessionLauncher (context: vscode.ExtensionContext): Promise<string> {
        const root = getSessionRegistryRoot()
        if (root === undefined) throw new Error('Independent MATLAB sessions require a local Windows extension host.')
        const launcher = path.join(root, 'launcher', 'LaunchMATLAB.ps1')
        if (this.launcherDeployment !== undefined) await this.launcherDeployment.catch(() => undefined)
        try {
            await access(launcher)
            await access(path.join(root, 'launcher', 'current.json'))
        } catch {
            return await this.deployLauncher(context)
        }
        return launcher
    }

    async installSessionLauncher (context: vscode.ExtensionContext, manual: boolean): Promise<void> {
        try {
            const launcherPath = await this.deployLauncher(context)
            if (manual) void vscode.window.showInformationMessage('MATLAB Session Launcher is ready at ' + launcherPath)
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            this.client.outputChannel.appendLine('MATLAB Session Launcher deployment failed: ' + detail)
            if (manual) void vscode.window.showErrorMessage('Could not install the MATLAB Session Launcher. ' + detail)
        }
    }

    getConnectionStatusBarItem (): vscode.StatusBarItem {
        return this.connectionStatusNotification
    }

    /**
     * Sends notification to language server to instruct it to either connect to or disconnect from MATLAB.
     * @param connectionAction The action - either 'connect' or 'disconnect'
     */
    sendConnectionActionNotification (connectionAction: 'connect' | 'disconnect', createNew = false): Promise<void> {
        if (connectionAction === 'connect' && createNew) this.sessionConnection.requestNewSession()
        return this.client.sendNotification(Notification.MatlabConnectionClientUpdate, {
            connectionAction,
            ...(createNew ? { createNew } : {})
        })
    }

    /**
     * Shows an error message to indicate that the language server cannot be started
     * from untrusted workspaces.
     */
    private showUntrustedWorkspaceError (): void {
        const manageAction = 'Manage Workspace Trust'
        void vscode.window.showErrorMessage(
            'MATLAB language server cannot run in an untrusted workspace.',
            manageAction
        ).then(choice => {
            if (choice === manageAction) {
                void vscode.commands.executeCommand('workbench.trust.manage')
            }
        })
    }

    /**
     * Sets up the connection to the MATLAB language server.
     * Does not start the language client.
     *
     * @param serverModule The path to the language server module
     * @returns The language client
     */
    private setupLanguageServer (context: vscode.ExtensionContext): MatlabLanguageClient {
        const serverModule: string = context.asAbsolutePath(path.join('server', 'out', 'index.js'))

        const args = this.serverArgs
        const serverOptions: ServerOptions = {
            run: {
                module: serverModule,
                transport: TransportKind.ipc,
                args
            },
            debug: {
                module: serverModule,
                transport: TransportKind.ipc,
                options: {
                    // --inspect=6009: runs the server in Node's Inspector mode so
                    // Visual Studio® Code can attach to the server for debugging
                    execArgv: ['--nolazy', '--inspect=6009', '--trace-warnings']
                },
                args
            }
        }

        // Options to control the language client
        const clientOptions: LanguageClientOptions = {
            // Register the server for plain text documents
            documentSelector: ['matlab']
        }

        // Create and start the language client
        const client = new MatlabLanguageClient(
            'matlabls',
            'MATLAB Language Server',
            serverOptions,
            clientOptions
        )

        this.own(client.onDidChangeState(({ newState }) => {
            if (newState !== State.Running) {
                this.sessionTermination.reset()
                this.sessionConnection.resetServer(newState === State.Starting ? this.registeredSession : undefined)
                this.updateConnectionStatusBar()
            }
        }))

        // Register the launch request before LS initialization, including onStart.
        this.own(client.onRequest('matlab/session/createPersistent', async ({ launchDesktop }: { launchDesktop: boolean }) => {
            const attempt = this.sessionConnection.beginPersistentLaunch()
            if (attempt === undefined) {
                throw new ResponseError(LSPErrorCodes.RequestFailed, 'The MATLAB connection attempt is no longer current.')
            }
            const installPath = vscode.workspace.getConfiguration('MATLAB').get<string>('installPath', '').trim()
            const folder = vscode.workspace.workspaceFolders?.[0]?.uri
            try {
                const session: RegisteredSession = await launchPersistentMatlab(
                    context.asAbsolutePath(path.join('scripts', 'LaunchMATLAB.ps1')),
                    installPath, launchDesktop, folder?.scheme === 'file' ? folder.fsPath : undefined
                )
                if (!this.sessionConnection.completePersistentLaunch(attempt, session)) {
                    throw new Error('The MATLAB connection attempt ended while MATLAB was starting.')
                }
                const { endpoint, certificatePath, apiKeyPath, release } = session
                return { url: endpoint, certificatePath, apiKeyPath, release }
            } catch (error) {
                throw new ResponseError(LSPErrorCodes.RequestFailed, error instanceof Error ? error.message : 'The MATLAB launcher failed.')
            }
        }))

        // Set up notification listeners
        this.own(
            client.onNotification(Notification.MatlabConnectionServerUpdate, (data: { connectionStatus: ConnectionStatus }) => {
                if (client.isRunning()) this.handleConnectionStatusChange(data)
            }),
            client.onNotification(Notification.MatlabLaunchFailed, () => this.handleMatlabLaunchFailed()),
            client.onNotification(Notification.MatlabFeatureUnavailable, () => this.handleFeatureUnavailable()),
            client.onNotification(Notification.MatlabFeatureUnavailableNoMatlab, () => this.handleFeatureUnavailableWithNoMatlab()),
            client.onNotification(Notification.LogTelemetryData, (data: TelemetryEvent) => this.handleTelemetryReceived(data))
        )

        return client
    }

    /**
     * Handles user input about whether to connect or disconnect from MATLAB®
     */
    private handleChangeMatlabConnection (): void {
        if (!vscode.workspace.isTrusted) {
            this.showUntrustedWorkspaceError()
            return
        }

        const connect = 'Connect to MATLAB'
        const disconnect = 'Disconnect from MATLAB'
        const switchSession = 'Switch MATLAB Session...'
        const options = [connect, disconnect]
        if (this.isMatlabConnected() && getSessionRegistryRoot() !== undefined) options.splice(1, 0, switchSession)

        const isSignInEnabled = LicensingUtils.isSignInSettingEnabled()
        const signOut = 'Sign Out of MATLAB'
        const isLicensed = LicensingUtils.getMinimalLicensingInfo() !== ''
        const isMatlabConnecting = this.sessionConnection.status === 'connecting'

        // Only show signout option when signin setting is enabled, MATLAB is connected and is licensed
        if (isSignInEnabled && isLicensed && this.isMatlabConnected()) {
            options.push(signOut)
        }

        void vscode.window.showQuickPick(options, {
            placeHolder: 'Change MATLAB Connection'
        }).then(async choice => {
            if (choice == null) {
                return
            }

            if (choice === connect) {
                // Opens the browser tab with licensing URL.
                // This will only occur when the tab is accidentally closed by the user and wants to
                // connect to MATLAB
                if (isSignInEnabled && !isLicensed && isMatlabConnecting) {
                    void this.client.sendNotification(Notification.LicensingServerUrl)
                }
                if (!isMatlabConnecting && !this.isMatlabConnected()) {
                    await this.chooseMatlabSession()
                }
            } else if (choice === disconnect) {
                await this.runSessionAction('disconnect')
            } else if (choice === switchSession) {
                await this.chooseMatlabSession(true)
            } else if (choice === signOut) {
                void this.client.sendNotification(Notification.LicensingDelete)
                await this.runSessionAction('disconnect')
            }
        }, reject => console.error(reject))
    }

    private async chooseMatlabSession (switching = false): Promise<void> {
        if (this.choosingSession) {
            return
        }
        this.choosingSession = true
        try {
            const sessions: RegisteredSession[] = (await discoverMatlabSessions()).filter(
                session => !switching || !isSameSession(this.sessionConnection.activeSession, session)
            )
            if (switching && sessions.length === 0) {
                void vscode.window.showInformationMessage('No other registered MATLAB sessions found.')
                return
            }
            let selected: RegisteredSession | undefined
            if (sessions.length > 0) {
                type SessionItem = vscode.QuickPickItem & { session?: RegisteredSession }
                const items: SessionItem[] = [
                    { label: 'Running MATLAB Sessions', kind: vscode.QuickPickItemKind.Separator },
                    ...sessions.map(session => ({
                        label: session.name,
                        description: `${session.release} · PID ${session.pid}`,
                        session
                    }))
                ]
                if (!switching) items.push({ label: 'New MATLAB Session' })
                const choice = await vscode.window.showQuickPick(items, { placeHolder: 'Select a MATLAB session' })
                if (choice == null) {
                    return
                }
                selected = choice.session
            }

            await this.runSessionAction(selected ?? 'new')
        } catch {
            this.client.outputChannel.appendLine('MATLAB session selection failed.')
            void vscode.window.showErrorMessage('Could not select a MATLAB session. See MATLAB Language Server Output for details.')
        } finally {
            this.choosingSession = false
        }
    }

    private async runSessionAction (action: SessionIdentity | 'new' | 'disconnect'): Promise<void> {
        if (!vscode.workspace.isTrusted) {
            this.showUntrustedWorkspaceError()
            return
        }
        try {
            await this.connectionActions.run(action)
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Could not change the MATLAB connection.'
            void vscode.window.showErrorMessage(message)
        }
    }

    private async prepareSessionConnection (selected?: RegisteredSession): Promise<void> {
        const wasRunning = this.client.isRunning()
        const previous = this.registeredSession
        const reuseTarget = selected !== undefined && previous !== undefined && isSameSession(previous, selected) &&
            previous.endpoint === selected.endpoint && previous.certificatePath === selected.certificatePath &&
            previous.apiKeyPath === selected.apiKeyPath && previous.release === selected.release
        this.registeredSession = selected
        const args = getServerArgs(this.diagnosticArgs)
        if (selected !== undefined) {
            args.push(`--matlabUrl=${selected.endpoint}`,
                `--matlabCertificatePath=${selected.certificatePath}`,
                `--matlabApiKeyPath=${selected.apiKeyPath}`,
                `--matlabRelease=${selected.release}`)
        }
        this.serverArgs.splice(0, this.serverArgs.length, ...args)
        if (!wasRunning || (selected !== undefined && !reuseTarget)) {
            try {
                await this.client.restart()
            } catch {
                this.registeredSession = undefined
                throw new Error('Could not restart the MATLAB language server to connect. See MATLAB Language Server Output for details.')
            }
        }
    }

    /**
     * Handler for the `matlab.openCommandWindow` command.
     * Verifies the workspace is trusted before opening the command window.
     */
    private async handleOpenCommandWindow (): Promise<void> {
        if (!vscode.workspace.isTrusted) {
            this.showUntrustedWorkspaceError()
            return
        }

        await this.terminalService.openTerminalOrBringToFront()
    }

    /**
     * Event handler called when the VS Code configuration is changed by the user
     */
    private handleConfigurationChanged (): void {
        const configuration = vscode.workspace.getConfiguration('MATLAB')

        // Updates the licensing status bar item and listeners based on the `signIn` setting.
        if (configuration.get<boolean>(LicensingUtils.LICENSING_SETTING_NAME) ?? false) {
            LicensingUtils.setupLicensingListeners(this.client)
        } else {
            LicensingUtils.removeLicensingListeners()
        }
    }

    /**
     * Checks if a connection to MATLAB is currently established.
     *
     * @returns `true` if MATLAB is connected, otherwise `false`.
     */
    private isMatlabConnected (): boolean {
        return this.sessionConnection.status === 'connected'
    }

    /**
     * Handles the notifiaction that the connection to MATLAB has changed (either has connected,
     * disconnected, or is in the process of connecting)
     *
     * @param data The notification data
     */
    private handleConnectionStatusChange ({ connectionStatus }: { connectionStatus: ConnectionStatus }): void {
        const target = this.sessionConnection.connectingTarget
        const wasTemporary = this.sessionConnection.type === 'Temporary'
        const intentionalDisconnect = this.connectionActions.disconnecting
        if (connectionStatus !== 'connected') this.sessionTermination.reset()
        this.sessionConnection.updateStatus(connectionStatus)
        this.updateConnectionStatusBar()

        if (connectionStatus === 'disconnected') {
            this.terminalService.closeTerminal()
            if (!intentionalDisconnect && target !== undefined) {
                void vscode.window.showErrorMessage(
                    `Could not connect to ${target.name}. See MATLAB Language Server Output for details.`
                )
            } else if (!intentionalDisconnect && wasTemporary) {
                this.offerMatlabRestart()
            }
        }
        this.connectionActions.notify(connectionStatus)
    }

    private updateConnectionStatusBar (): void {
        const { status } = this.sessionConnection
        if (status === 'connected') {
            this.connectionStatusNotification.text = CONNECTION_STATUS_LABELS.CONNECTED
            const licensingInfo = LicensingUtils.getMinimalLicensingInfo()

            if (LicensingUtils.isSignInSettingEnabled() && licensingInfo !== '') {
                this.connectionStatusNotification.text += licensingInfo
            }
        } else {
            this.connectionStatusNotification.text = status === 'connecting'
                ? CONNECTION_STATUS_LABELS.CONNECTING
                : CONNECTION_STATUS_LABELS.NOT_CONNECTED
        }
        this.updateConnectionTooltip()
    }

    private updateSessionName (session: SessionIdentity, name: string): void {
        if (isSameSession(this.registeredSession, session) && this.registeredSession !== undefined) {
            this.registeredSession.name = name
        }
        this.sessionConnection.renameSession(session, name)
        if (isSameSession(this.sessionConnection.activeSession, session)) this.updateConnectionTooltip()
    }

    private updateConnectionTooltip (): void {
        const { status, activeSession, type } = this.sessionConnection
        const label = status === 'connected' ? 'Connected' : status === 'connecting' ? 'Establishing Connection' : 'Not Connected'
        const lines = [`Connection Status: ${label}`]
        if (status === 'connected') {
            const release = activeSession?.release ?? this.sessionConnection.release
            if (release !== undefined) lines.push(`MATLAB Release: ${release}`)
            if (activeSession !== undefined) {
                lines.push(`Session Name: ${activeSession.name}`, `PID: ${activeSession.pid}`,
                    `Launch Mode: ${activeSession.desktop ? 'Desktop' : 'Headless'}`)
            }
            if (type !== undefined) {
                lines.push(`Session Type: ${type}`)
                lines.push(type === 'Persistent'
                    ? 'Disconnect leaves MATLAB running.'
                    : 'Disconnect closes MATLAB.')
            }
        }
        this.connectionStatusNotification.tooltip = lines.join('\n')
    }

    private offerMatlabRestart (): void {
        const { message, options } = NotificationConstants.MATLAB_CLOSED
        void vscode.window.showWarningMessage(message, ...options).then(choice => {
            if (choice != null) {
                this.telemetryLogger.logEvent({
                    eventKey: 'ML_VS_CODE_ACTIONS',
                    data: {
                        action_type: 'restartMATLAB',
                        result: ''
                    }
                })
                void this.sendConnectionActionNotification('connect')
            }
        }, reject => console.error(reject))
    }

    /**
     * Handles the notification that MATLAB failed to launch successfully. This most likely indicates that
     * either MATLAB is not installed or the installPath setting is not configured correctly.
     */
    private handleMatlabLaunchFailed (): void {
        const message = NotificationConstants.MATLAB_LAUNCH_FAILED.message
        const options = NotificationConstants.MATLAB_LAUNCH_FAILED.options
        const url = 'https://www.mathworks.com/products/get-matlab.html'

        this.terminalService.closeTerminal()

        const configuration = vscode.workspace.getConfiguration('MATLAB')
        const shouldShowPopup = configuration.get<boolean>('showFeatureNotAvailableError') ?? true

        if (shouldShowPopup) {
            vscode.window.showErrorMessage(message, ...options).then(choice => {
                switch (choice) {
                    case options[0]: // Get MATLAB
                        void vscode.env.openExternal(vscode.Uri.parse(url))
                        break
                    case options[1]: // Open settings
                        void vscode.commands.executeCommand(OPEN_SETTINGS_COMMAND, MATLAB_INSTALL_PATH_SETTING)
                        break
                    case options[2]: // Do not show again
                        // Selected to not show again
                        void configuration.update('showFeatureNotAvailableError', false, true)
                        break
                }
            }, reject => console.error(reject))
        }
    }

    /**
    * Handles the notification that a triggered feature is unavailable without MATLAB running
    */
    private handleFeatureUnavailable (): void {
        const message = NotificationConstants.FEATURE_UNAVAILABLE.message
        const options = NotificationConstants.FEATURE_UNAVAILABLE.options

        this.terminalService.closeTerminal()

        const configuration = vscode.workspace.getConfiguration('MATLAB')
        const shouldShowPopup = configuration.get<boolean>('showFeatureNotAvailableError') ?? true

        if (shouldShowPopup) {
            vscode.window.showErrorMessage(
                message,
                ...options
            ).then(choice => {
                switch (choice) {
                    case options[0]: // Get MATLAB
                        // Selected to start MATLAB
                        void this.sendConnectionActionNotification('connect')
                        break
                    case options[1]: // Do not show again
                        // Selected to not show again
                        void configuration.update('showFeatureNotAvailableError', false, true)
                        break
                }
            }, reject => console.error(reject))
        }
    }

    /**
     * Handles the notification that a triggered feature is unavailable without MATLAB running,
     * and MATLAB is also unavailable on the system.
     */
    private handleFeatureUnavailableWithNoMatlab (): void {
        const message = NotificationConstants.FEATURE_UNAVAILABLE_NO_MATLAB.message
        const options = NotificationConstants.FEATURE_UNAVAILABLE_NO_MATLAB.options
        const url = 'https://www.mathworks.com/products/get-matlab.html'

        this.terminalService.closeTerminal()

        const configuration = vscode.workspace.getConfiguration('MATLAB')
        const shouldShowPopup = configuration.get<boolean>('showFeatureNotAvailableError') ?? true

        if (shouldShowPopup) {
            vscode.window.showErrorMessage(message, ...options).then(choice => {
                switch (choice) {
                    case options[0]: // Get MATLAB
                        void vscode.env.openExternal(vscode.Uri.parse(url))
                        break
                    case options[1]: // Open settings
                        void vscode.commands.executeCommand(OPEN_SETTINGS_COMMAND, MATLAB_INSTALL_PATH_SETTING)
                        break
                    case options[2]: // Do not show again
                        // Selected to not show again
                        void configuration.update('showFeatureNotAvailableError', false, true)
                }
            }, reject => console.error(reject))
        }
    }

    private handleTelemetryReceived (event: TelemetryEvent): void {
        event.eventKey = `ML_VS_CODE_${event.eventKey}`
        this.telemetryLogger.logEvent(event)
    }

    async dispose (): Promise<void> {
        await this.client.stop()
        super.dispose()
    }
}

/**
 * Gets the arguments with which to launch the language server
 *
 * @param context The extension context
 * @returns An array of arguments
 */
function getServerArgs (diagnosticArgs: readonly string[]): string[] {
    const configuration = vscode.workspace.getConfiguration('MATLAB')
    const args = [
        `--matlabInstallPath=${configuration.get<string>('installPath') ?? ''}`,
        `--matlabConnectionTiming=${configuration.get<string>('launchMatlab') ?? 'onStart'}`,
        '--snippetIgnoreList=\'For Loop;If Statement;If-Else Statement;While Loop;Try-Catch Statement;Switch Statement;Function Definition;Class Definition;Parallel For Loop;SPMD block\''
    ]

    if (configuration.get<boolean>('indexWorkspace') ?? false) {
        args.push('--indexWorkspace')
    }

    return args.concat(diagnosticArgs)
}

function getSessionDiagnosticArgs (): string[] {
    const diagnostics = vscode.workspace.getConfiguration('matlabConciseOpen.sessionDiagnostics')
    if (!diagnostics.get<boolean>('enabled', false)) return []

    return [
        '--sessionDiagnostics',
        ...(diagnostics.get<boolean>('managedDesktop', false) ? ['--sessionDiagnosticManagedDesktop'] : []),
        `--sessionDiagnosticTransport=${diagnostics.get<string>('transport', 'default')}`,
        `--sessionDiagnosticHandshake=${diagnostics.get<string>('handshake', 'default')}`
    ]
}

/**
 * Handles enabling MATLAB licensing workflows.
 *
 * Checks if the `signIn` setting is enabled. If it is not enabled,
 * updates the setting to enable it and displays a message indicating the workflows
 * have been enabled. If it is already enabled, displays a message indicating that.
 *
 * @param context - The context in which the extension is running.
 * @returns A promise that resolves when the operation is complete.
 */
async function handleEnableSignIn (): Promise<void> {
    const configuration = vscode.workspace.getConfiguration('MATLAB')
    const enable = 'Enable'
    const disable = 'Disable'

    const choices = LicensingUtils.isSignInSettingEnabled() ? [disable] : [enable]

    const choice = await vscode.window.showQuickPick(choices, {
        placeHolder: 'Manage Sign In Options'
    })

    if (choice == null) {
        return
    }

    if (choice === 'Enable') {
        await configuration.update(LicensingUtils.LICENSING_SETTING_NAME, true, vscode.ConfigurationTarget.Global)
        void vscode.window.showInformationMessage('Sign In Options enabled.')
    } else if (choice === 'Disable') {
        await configuration.update(LicensingUtils.LICENSING_SETTING_NAME, false, vscode.ConfigurationTarget.Global)
        void vscode.window.showInformationMessage('Sign In Options disabled.')
    }
}
