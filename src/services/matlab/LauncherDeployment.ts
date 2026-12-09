import { execFile } from 'node:child_process'
import * as path from 'node:path'
import { promisify } from 'node:util'

import { getSessionRegistryRoot } from './SessionDiscovery'

const execFileAsync = promisify(execFile)

export async function deploySessionLauncher (extensionRoot: string): Promise<string> {
    const registryRoot = getSessionRegistryRoot()
    if (!registryRoot || !process.env.SystemRoot) {
        throw new Error('The MATLAB Session Launcher is available on Windows.')
    }

    const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const args = [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', path.join(extensionRoot, 'scripts', 'InstallSessionLauncher.ps1'),
        '-ExtensionRoot', extensionRoot, '-LauncherRoot', path.join(registryRoot, 'launcher')
    ]
    const env = { ...process.env }
    delete env.PSModulePath
    try {
        const { stdout } = await execFileAsync(powershell, args, { env, windowsHide: true, timeout: 45000 })
        return (JSON.parse(stdout) as { launcherPath: string }).launcherPath
    } catch (error) {
        const detail = (error as { stderr?: string }).stderr?.trim()
        throw new Error(detail || 'The MATLAB Session Launcher deployment could not complete.')
    }
}
